'use strict'

// What happened in the app, on this device only: one JSON line per event in <profile>/.audit/journal, plus hourly figures
// (metrics.cjs). It is never synced or sent, and "Daten senden" neither reads nor controls it. Names, paths and texts
// never get here: notes are pseudonyms, and every word passes redact.cjs.
//
// It must not be felt. An event costs microseconds and goes to memory; a timer that runs once and is started only by an
// event writes the collected lines two seconds later, off the main thread. Without events nothing runs. A full disk, a
// read-only profile or a wrong clock costs lines, never an error: every failure ends here.
//
// Line: { t: ms, s: start id, q: number, l: level, a: area, e: event, n?: note, ms?, b?: bytes, c?: code, d?: details }.
// `q` counts up per start, so a gap shows lost lines. Only the last line of a write can be cut off (a crash, a full
// disk); a reader skips what it cannot parse.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const zlib = require('node:zlib')
const { randomBytes } = require('node:crypto')
const { promisify } = require('node:util')
const { safeErrorMessage } = require('../diagnostics.cjs')
const { DEFAULT_DELAYS_MS, retryWhileBusy } = require('../fs-retry.cjs')
const { createMetrics } = require('./metrics.cjs')
const { forgetPast, longPast } = require('./past.cjs')
const { auditFolder, createPseudonyms, loadKey, removeKey } = require('./pseudonyms.cjs')
const { createRedactor } = require('./redact.cjs')

/** Whether the journal runs for somebody who never touched its switch. The only place that decides this. */
const JOURNAL_ON_BY_DEFAULT = true

const AREAS = new Set(['app', 'window', 'ipc', 'vault', 'save', 'open', 'sync', 'conflict', 'convert', 'import', 'history', 'trash', 'update', 'share', 'search', 'recognise', 'ai', 'addon', 'disk', 'settings', 'audit'])
const LEVELS = new Set(['error', 'warn', 'info', 'debug'])
const EVENT = /^[a-z][a-z0-9-]{0,39}(?:\.[a-z0-9-]{1,40})?$/u
const CODE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/u
const DETAIL = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/u
const DAY_MS = 86_400_000
/** Of this many lines the journal remembers level and area, once somebody waits for news (`news`). */
const MARKS = 128
const ORDER = ['error', 'warn', 'info', 'debug']
const LIMITS = Object.freeze({
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 16 * 1024 * 1024,
  days: 30,
  /** For the running month, and once more for all the months before it. */
  metricsBytes: 2 * 1024 * 1024,
  metricsMonths: 12,
  /** Lines of one event: more than this are only counted. */
  perSecond: 200,
  perHour: 5000,
  flushMs: 2000,
  flushBytes: 64 * 1024,
  /** Kept in memory while nothing can be written; older lines fall off. */
  bufferBytes: 256 * 1024,
  lineBytes: 4096,
  /** With less free space than this the journal leaves the rest to the notes. */
  freeBytes: 64 * 1024 * 1024,
  retryMs: 60_000,
  retryMaxMs: 30 * 60_000,
  tidyMs: 30_000,
  /** "Löschen" waits this long for a write that is under way (a dead network drive never answers). */
  clearWaitMs: 400,
  /** Another process of the same profile may still write to a file younger than this. */
  settledMs: 60 * 60_000,
})
const JOURNAL_FILE = /^(\d{4}-\d{2}-\d{2})-(\d{1,6})\.jsonl(\.gz)?$/u
const METRICS_FILE = /^metrics-(\d{4}-\d{2})\.jsonl(\.gz)?$/u
const OWN_FILE = /^(?:\d{4}-\d{2}-\d{2}-\d{1,6}|metrics-\d{4}-\d{2})\.jsonl(?:\.gz)?(?:\.tmp)?$/u

const journalFolder = (userData) => path.join(auditFolder(userData), 'journal')
/**
 * Outside that folder: app-data-reset.cjs keeps it so that "off" stays off. It speaks for this device only, so it has a
 * dot too: a vault that holds the profile would carry it to the others.
 */
const choiceFile = (userData) => path.join(userData, '.journal-choice.json')
const two = (value) => String(value).padStart(2, '0')
/** The day on the owner's clock, for file names and "since"; the times inside the lines are UTC. */
const dayOf = (time) => { const date = new Date(time); return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}` }
const round = (value) => (value < 100 ? Math.round(value * 10) / 10 : Math.round(value))

/** The owner's choice. No file: the default. A file that cannot be read may say "off", so it counts as that. */
function readChoice(userData, read = (file) => fs.readFileSync(file, 'utf8')) {
  try {
    return JSON.parse(read(choiceFile(userData))).on === true
  } catch (error) {
    return error?.code === 'ENOENT' ? JOURNAL_ON_BY_DEFAULT : false
  }
}

function writeChoice(userData, on) {
  const file = choiceFile(userData)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temporary, `${JSON.stringify({ on })}\n`, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, file)
  } catch (error) {
    try { fs.unlinkSync(temporary) } catch { /* never written */ }
    throw error
  }
}

/** What a late write brought back after "Löschen" must not stay: tried for some minutes more. */
const LATE_DELAYS_MS = Object.freeze([...DEFAULT_DELAYS_MS, 5000, 15_000, 60_000, 180_000])

/**
 * options: userData() -> profile folder, secrets() -> strings held in memory that must never appear, appRoots,
 * version, and for tests: now, mono, setTimer, clearTimer, limits, io (appendFile, appendFileSync, statfs, unlink), platform.
 */
function createJournal(options) {
  const limits = { ...LIMITS, ...options.limits }
  const now = options.now ?? Date.now
  const mono = options.mono ?? (() => performance.now())
  const setTimer = options.setTimer ?? ((run, ms) => { const timer = setTimeout(run, ms); timer.unref?.(); return timer })
  const clearTimer = options.clearTimer ?? clearTimeout
  const io = { appendFile: fsp.appendFile, appendFileSync: fs.appendFileSync, statfs: fsp.statfs, unlink: fsp.unlink, ...options.io }
  /** Never rejects. On Windows a file that a virus scanner or a backup reads just now cannot be deleted: tried again. */
  const remove = (target, delays = DEFAULT_DELAYS_MS) => retryWhileBusy(() => io.unlink(target), { delays, platform: options.platform }).catch(() => {})
  const start = randomBytes(4).toString('hex')
  const metrics = createMetrics()

  /** null until open(): the choice is not known yet, so events wait in memory and nothing is written. */
  let on = null
  let closed = false
  let folder = ''
  let names = null
  let sequence = 0
  let lines = []
  let bytes = 0
  let timer = null
  let writing = null
  /** What flush() has taken and not yet handed to the disk. */
  let held = null
  let tidying = null
  let tidyTimer = null
  /** Counts up with every deletion, so work that began before it leaves nothing behind. */
  let generation = 0
  /** Counts up with "Löschen" only: a write that ends after it takes its file away again. */
  let clearings = 0
  let file = null
  /** Files given up by "Löschen", which a late write may still reach: their names are not used again. */
  const spent = new Set()
  /** Writes "Löschen" did not wait for. The month has one file: new figures wait until these have taken theirs away. */
  let late = 0
  /** The choice in force could not be saved. */
  let unsaved = false
  /** Full files of this start: nobody writes to them any more. */
  const finished = new Set()
  let failure = null
  let failures = 0
  let retryAt = 0
  let checkedSpaceAt = -Infinity
  const recent = new Map()
  /** More detail (`debug`) until this moment of `mono`: 0 for not. Nothing runs for it, each line asks. */
  let detailUntil = 0
  let marks = null
  const waiting = new Set()

  // The key is read (or made) with the first name, not at the start. Without one, a name is left out and the rest goes on:
  // a key that cannot be read says nothing about the disk.
  let keyRetryAt = 0
  const pseudonyms = {
    note: (value) => keyed()?.note(value) ?? '…',
    text: (value) => keyed()?.text(value) ?? '…',
  }
  const keyed = () => {
    if (names || !folder) return names
    if (mono() < keyRetryAt) return null
    try { names = createPseudonyms(loadKey(options.userData(), { create: true })) } catch { keyRetryAt = mono() + limits.retryMs }
    return names
  }
  const redactor = createRedactor({ secrets: options.secrets, pseudonyms, appRoots: options.appRoots })

  const failed = (error) => {
    failure = typeof error?.code === 'string' && CODE.test(error.code) ? error.code : 'unknown'
    retryAt = mono() + Math.min(limits.retryMaxMs, limits.retryMs * 2 ** failures)
    failures = Math.min(failures + 1, 10)
    if (file) file.cut = true
  }

  // ---- lines

  const detailsOf = (details) => {
    const out = {}
    let left = 16
    for (const key of Object.keys(details)) {
      const value = details[key]
      if (left === 0 || !DETAIL.test(key)) continue
      if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value
      else if (typeof value === 'string' && value) out[key] = redactor.log(value)
      else if (Array.isArray(value)) out[key] = value.slice(0, 8).flatMap((item) => (typeof item === 'number' ? [item] : typeof item === 'string' ? [redactor.log(item, 120)] : []))
      else continue
      left -= 1
    }
    return left < 16 ? out : undefined
  }

  /** False when this event has had its share of the second or of the hour; it is then only counted. */
  const allowed = (id) => {
    const at = mono()
    let entry = recent.get(id)
    if (!entry) recent.set(id, entry = { second: at, inSecond: 0, hour: at, inHour: 0, skipped: 0 })
    if (at - entry.second >= 1000) { entry.second = at; entry.inSecond = 0 }
    if (at - entry.hour >= 3_600_000) { entry.hour = at; entry.inHour = 0 }
    if (entry.inSecond < limits.perSecond && entry.inHour < limits.perHour) {
      entry.inSecond += 1
      entry.inHour += 1
      return true
    }
    entry.skipped += 1
    return false
  }

  const push = (line) => {
    lines.push(line)
    bytes += line.length
    while (bytes > limits.bufferBytes && lines.length > 1) bytes -= lines.shift().length
  }

  const compose = (level, area, event, fields) => {
    const line = { t: Number.isFinite(fields.at) ? fields.at : now(), s: start, q: ++sequence, l: level, a: area, e: event }
    if (fields.note) line.n = pseudonyms.note(fields.note)
    if (Number.isFinite(fields.ms)) line.ms = round(fields.ms)
    if (Number.isFinite(fields.bytes)) line.b = Math.round(fields.bytes)
    let details = fields.d ? detailsOf(fields.d) : undefined
    // Both of these are clean already, and the engine's sentences keep their quotes: "(reading 'length')".
    if (fields.error !== undefined) {
      const { code, ...rest } = redactor.error(fields.error)
      if (code) line.c = code
      details = { ...details, ...rest }
    }
    const engine = safeErrorMessage(fields.engine)
    if (engine) details = { ...details, msg: engine }
    if (typeof fields.code === 'string' && CODE.test(fields.code)) line.c = fields.code
    if (details) line.d = details
    let text = JSON.stringify(line)
    if (text.length > limits.lineBytes) text = JSON.stringify({ ...line, d: { cut: true } })
    return `${text}\n`
  }

  /**
   * One event. fields: note (path), ms, bytes, code, error (anything thrown), engine (a message that is kept only when it
   * is one of the engine's fixed sentences), d (fixed words and numbers only), at (when it was, if not now).
   * `now: true` writes before it returns, for the moment after which there may be none.
   */
  function record(level, area, event, fields = {}) {
    if (on === false || closed) return
    try {
      if (!LEVELS.has(level) || !AREAS.has(area) || !EVENT.test(event) || (level === 'debug' && !detailed())) return
      if (metrics.hourPassed(now())) figures()
      metrics.count(`event.${area}.${event}`)
      if (!allowed(`${area}.${event}`)) return
      push(compose(level, area, event, fields))
      if (marks) marks[sequence % MARKS] = { q: sequence, level, area }
      if (waiting.size) for (const tell of [...waiting]) tell()
      if (fields.now) flushSync()
      else if (level === 'error' || bytes >= limits.flushBytes) void flush()
      else arm()
    } catch { /* the journal never disturbs what it describes */ }
  }

  // ---- for the audit access (live-answers.cjs)

  const detailed = () => detailUntil > 0 && mono() < detailUntil

  /** More detail for `ms`; 0 ends it. */
  function detail(ms) {
    const was = detailed()
    detailUntil = 0
    if (on !== true || closed) return
    if (ms > 0) { detailUntil = mono() + ms; record('info', 'audit', 'detail-on', { d: { minutes: Math.round(ms / 60_000) } }) } else if (was) record('info', 'audit', 'detail-off')
  }

  /**
   * Resolves when a line after number `after` of this start is on the disk that has this level or a worse one and one of
   * these areas, or after `ms`. The lines themselves are for the readers of the files. Waits for a line, looks at no clock.
   */
  async function news({ after = 0, level = 'debug', areas = [], ms, signal, settleMs = 150 }) {
    if (on !== true || closed) return false
    const fits = (mark) => ORDER.indexOf(mark.level) <= ORDER.indexOf(level) && (!areas.length || areas.includes(mark.area))
    marks ??= new Array(MARKS)
    // Of one it does not remember it cannot say no.
    const there = () => {
      if (sequence - after > MARKS) return true
      for (let q = Math.max(1, after + 1); q <= sequence; q += 1) if (marks[q % MARKS]?.q !== q || fits(marks[q % MARKS])) return true
      return false
    }
    const pause = (time, woken) => new Promise((resolve) => {
      const done = () => { clearTimeout(limit); waiting.delete(tell); signal?.removeEventListener('abort', done); resolve() }
      const tell = () => { if (woken()) done() }
      const limit = setTimeout(done, time)
      if (signal?.aborted) { done(); return }
      signal?.addEventListener('abort', done, { once: true })
      waiting.add(tell)
    })
    if (!there()) await pause(ms, there)
    if (signal?.aborted || !there()) return false
    // What belongs together comes together, and every line is one write less.
    await pause(settleMs, () => false)
    await flush()
    if (lines.length) await flush()
    return true
  }

  // ---- figures

  /** A duration for the figures only: no line, no timer. */
  function time(name, ms) {
    if (on === false || closed) return
    try {
      if (metrics.hourPassed(now())) { figures(); void flush() }
      metrics.time(name, ms)
    } catch { /* see record */ }
  }

  function merge(name, histogram) {
    if (on === false || closed) return
    try {
      if (metrics.hourPassed(now())) { figures(); void flush() }
      metrics.merge(name, histogram)
    } catch { /* see record */ }
  }

  const waitingFigures = []
  const figures = () => {
    const line = metrics.take(now())
    if (!line) return
    try { for (const [name, value] of Object.entries(options.gauges?.() ?? {})) if (Number.isFinite(value)) (line.g ??= {})[name] = value } catch { /* not available */ }
    waitingFigures.push(`${JSON.stringify({ ...line, s: start, ...(options.version ? { v: options.version } : {}) })}\n`)
    if (waitingFigures.length > 48) waitingFigures.shift()
  }

  // ---- writing

  const arm = () => {
    // After a failure the next event past the pause tries again; no timer waits for it.
    if (timer || writing || on !== true || mono() < retryAt) return
    timer = setTimer(() => { timer = null; void flush() }, limits.flushMs)
  }
  const disarm = () => { if (timer) { clearTimer(timer); timer = null } }

  /** A new file per start, day and 2 MB, never one that exists: two processes never share one. */
  const currentFile = (size) => {
    const day = dayOf(now())
    if (file && file.day === day && (file.size === 0 || file.size + size <= limits.fileBytes)) return file
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    let number = 0
    for (const name of fs.readdirSync(folder)) {
      const match = JOURNAL_FILE.exec(name)
      if (match?.[1] === day) number = Math.max(number, Number(match[2]))
    }
    for (let attempt = 1; ; attempt += 1) {
      const candidate = path.join(folder, `${day}-${number + attempt}.jsonl`)
      if (spent.has(candidate)) continue
      try {
        fs.closeSync(fs.openSync(candidate, 'ax', 0o600))
        if (file) { finished.add(file.path); tidySoon(0) }
        file = { path: candidate, day, size: 0, cut: false }
        return file
      } catch (error) {
        if (error?.code !== 'EEXIST' || attempt >= 50) throw error
      }
    }
  }

  const take = () => {
    const chunk = lines
    lines = []
    bytes = 0
    for (const [id, entry] of recent) {
      if (!entry.skipped || mono() - entry.second < 1000) continue
      chunk.push(compose('warn', 'audit', 'skipped', { d: { event: id, count: entry.skipped } }))
      entry.skipped = 0
    }
    return chunk
  }
  const giveBack = (chunk) => {
    lines = [...chunk, ...lines]
    bytes = lines.reduce((sum, line) => sum + line.length, 0)
    while (bytes > limits.bufferBytes && lines.length > 1) bytes -= lines.shift().length
  }
  /** After a failed write the file may end in half a line: the next one starts on its own. */
  const textFor = (target, chunk) => `${target.cut ? '\n' : ''}${chunk.join('')}`
  const written = (target, text) => {
    target.size += Buffer.byteLength(text)
    target.cut = false
    failure = null
    failures = 0
    retryAt = 0
  }
  const metricsPath = () => path.join(folder, `metrics-${dayOf(now()).slice(0, 7)}.jsonl`)

  /** The figures of the running month stop at their limit; what is there stays. */
  const roomForFigures = () => { try { return fs.statSync(metricsPath()).size < limits.metricsBytes } catch { return true } }

  /** The promise never rejects: a write that fails is noted and tried again later. */
  function flush() {
    if (writing) return writing
    if (on !== true || closed || (!lines.length && !(waitingFigures.length && !late)) || mono() < retryAt) return Promise.resolve()
    disarm()
    const own = write({ chunk: take(), figuresText: late ? [] : waitingFigures.splice(0) }).catch(failed)
    writing = own
    // Here and not in write(): that one can end before `writing` is set, when there is nothing to wait for.
    void own.then(() => {
      // After "Löschen" another write may have begun.
      if (writing !== own) return
      writing = null
      if (lines.length) arm()
    }).catch(() => {})
    return own
  }

  async function write(mine) {
    const { chunk, figuresText } = mine
    held = mine
    const clearing = clearings
    /** Appends, unless everything was deleted meanwhile: then the file goes that this write may have brought back. */
    const append = async (target, text) => {
      // Also after a write that failed half way.
      try { await io.appendFile(target, text, { mode: 0o600 }) } finally { if (clearing !== clearings) await remove(target, LATE_DELAYS_MS) }
    }
    let began = -1
    try {
      if (mono() - checkedSpaceAt > 60_000) {
        const space = await io.statfs(options.userData()).catch(() => null)
        checkedSpaceAt = mono()
        if (space && space.bavail * space.bsize < limits.freeBytes) throw Object.assign(new Error('low'), { code: 'low-space' })
      }
      // Switched off, deleted, or already written by flushSync().
      if (held !== mine) return
      held = null
      began = generation
      if (chunk.length) {
        let target = currentFile(bytesOf(chunk))
        let text = textFor(target, chunk)
        try {
          await append(target.path, text)
        } catch (error) {
          if (clearing !== clearings) return
          // Somebody emptied the folder by hand: start over once.
          if (error?.code !== 'ENOENT') throw error
          file = null
          target = currentFile(bytesOf(chunk))
          text = textFor(target, chunk)
          await append(target.path, text)
        }
        if (clearing !== clearings) return
        written(target, text)
        chunk.length = 0
      }
      if (figuresText.length && began === generation) {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
        if (roomForFigures()) await append(metricsPath(), figuresText.join(''))
        figuresText.length = 0
      }
      tidySoon(limits.tidyMs)
    } catch (error) {
      if (clearing !== clearings) return
      checkedSpaceAt = -Infinity
      failed(error)
      if (on === true && (held === mine || began === generation)) { giveBack(chunk); waitingFigures.unshift(...figuresText) }
      if (held === mine) held = null
    }
  }
  const bytesOf = (chunk) => chunk.reduce((sum, line) => sum + line.length, 0)

  /** Writes what waits before it returns. For a crash and the end of the app; a failure is only noted. */
  function flushSync() {
    if (on !== true || closed || mono() < retryAt) return
    disarm()
    if (held) {
      // Taken by flush() but not written yet.
      waitingFigures.unshift(...held.figuresText)
      giveBack(held.chunk)
      held = null
    }
    const chunk = take()
    try {
      if (chunk.length) {
        const target = currentFile(bytesOf(chunk))
        const text = textFor(target, chunk)
        io.appendFileSync(target.path, text, { mode: 0o600 })
        written(target, text)
        chunk.length = 0
      }
      if (waitingFigures.length && !late) {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
        if (roomForFigures()) io.appendFileSync(metricsPath(), waitingFigures.join(''), { mode: 0o600 })
        waitingFigures.length = 0
      }
    } catch (error) {
      failed(error)
      giveBack(chunk)
    }
  }

  // ---- keeping the folder small

  const tidySoon = (ms) => {
    if (tidyTimer || tidying || closed || (ms > 0 && tidied === dayOf(now()))) return
    tidyTimer = setTimer(() => { tidyTimer = null; tidying = tidy().catch(() => {}).finally(() => { tidying = null }) }, ms)
  }
  let tidied = ''

  const listed = async () => {
    const files = []
    for (const name of await fsp.readdir(folder).catch(() => [])) {
      if (!OWN_FILE.test(name)) continue
      const info = await fsp.stat(path.join(folder, name)).catch(() => null)
      if (info?.isFile()) files.push({ name, path: path.join(folder, name), size: info.size, mtime: info.mtimeMs })
    }
    return files
  }

  async function tidy() {
    const mine = generation
    const clearing = clearings
    const gone = () => mine !== generation || closed
    tidied = dayOf(now())
    const month = tidied.slice(0, 7)
    for (const item of await listed()) {
      if (gone()) return
      const done = item.name.startsWith('metrics-') ? !item.name.includes(month) : item.path !== file?.path
      if (!item.name.endsWith('.jsonl') || !done || item.size < 4096 || (!finished.has(item.path) && Math.abs(now() - item.mtime) < limits.settledMs)) {
        // Left over from a compression that was cut off.
        if (item.name.endsWith('.tmp') && Math.abs(now() - item.mtime) > limits.settledMs) await fsp.unlink(item.path).catch(() => {})
        continue
      }
      const packed = `${item.path}.gz`
      const temporary = `${packed}.tmp`
      try {
        await fsp.writeFile(temporary, await promisify(zlib.gzip)(await fsp.readFile(item.path)), { mode: 0o600 })
        const after = await fsp.stat(item.path)
        if (gone() || after.size !== item.size) { await remove(temporary); continue }
        await fsp.rename(temporary, packed)
        if (clearing !== clearings) { await remove(packed, LATE_DELAYS_MS); return }
        await fsp.unlink(item.path)
      } catch {
        await remove(temporary)
      }
    }
    if (gone()) return
    const files = await listed()
    // A day in the future comes from a clock that was or is wrong. It would never grow old, so it is the first to go
    // when space is short, and only then: with the clock wrong now, it is in truth the newest.
    const tomorrow = dayOf(now() + DAY_MS)
    const age = (day) => (day > tomorrow ? '' : day)
    const journals = files.flatMap((item) => { const match = JOURNAL_FILE.exec(item.name); return match && item.path !== file?.path ? [{ ...item, day: age(match[1]), number: Number(match[2]) }] : [] })
      .sort((left, right) => (left.day === right.day ? left.number - right.number : left.day < right.day ? -1 : 1))
    const date = new Date(now())
    const months = files.flatMap((item) => { const match = METRICS_FILE.exec(item.name); return match && match[1] !== month ? [{ ...item, month: age(match[1]) }] : [] }).sort((left, right) => (left.month < right.month ? -1 : 1))
    // Packed or not, it is the same file.
    const idOf = ({ name }) => name.replace(/\.gz$/u, '')
    const past = longPast(folder, [
      ...journals.filter((item) => item.day).map((item) => { const [year, number, day] = item.day.split('-').map(Number); return { id: idOf(item), over: date - new Date(year, number - 1, day + 1 + limits.days) } }),
      ...months.filter((item) => item.month).map((item) => { const [year, number] = item.month.split('-').map(Number); return { id: idOf(item), over: date - new Date(year, number - 1 + limits.metricsMonths, 1) } }),
    ], now())
    let total = journals.reduce((sum, item) => sum + item.size, limits.fileBytes)
    for (const item of journals) {
      if (gone()) return
      if (total <= limits.totalBytes && !past.has(idOf(item))) continue
      await fsp.unlink(item.path).catch(() => {})
      total -= item.size
    }
    let figuresTotal = months.reduce((sum, item) => sum + item.size, 0)
    for (const item of months) {
      if (gone()) return
      if (figuresTotal <= limits.metricsBytes && !past.has(idOf(item))) continue
      await fsp.unlink(item.path).catch(() => {})
      figuresTotal -= item.size
    }
  }

  // ---- switch, deletion, state

  /** Reads the owner's choice and begins to write. Called once the profile folder is final. */
  function open() {
    if (on !== null || closed) return
    folder = journalFolder(options.userData())
    on = readChoice(options.userData())
    if (on) { if (lines.length) arm() } else forget()
  }

  const forget = () => {
    disarm()
    held = null
    lines = []
    bytes = 0
    recent.clear()
    metrics.clear()
    waitingFigures.length = 0
  }

  /** Off stops at once, even when the choice cannot be saved; the error then tells the caller so. */
  function setOn(value) {
    open()
    if (value === on && !unsaved) return
    if (!value) {
      if (on) record('info', 'audit', 'journal-off')
      if (on) figures()
      flushSync()
      on = false
      detailUntil = 0
      generation += 1
      forget()
      unsaved = true
      writeChoice(options.userData(), false)
      unsaved = false
      return
    }
    writeChoice(options.userData(), true)
    unsaved = false
    on = true
    retryAt = 0
    record('info', 'audit', 'journal-on')
  }

  /** Removes every file, the figures and the key. True when nothing is left. */
  async function clear() {
    open()
    generation += 1
    clearings += 1
    forget()
    names = null
    keyRetryAt = 0
    if (file && writing) spent.add(file.path)
    file = null
    if (tidyTimer) { clearTimer(tidyTimer); tidyTimer = null }
    let keyless = removeKey(options.userData())
    let patience
    await Promise.race([Promise.allSettled([writing, tidying]), new Promise((resolve) => { patience = setTimeout(resolve, limits.clearWaitMs) })])
    clearTimeout(patience)
    // One that is still under way takes its file away itself when it ends (see write and tidy).
    if (writing) {
      late += 1
      void writing.then(() => { late -= 1; return flush() })
    }
    writing = null
    file = null
    await Promise.all((await listed()).filter((item) => item.path !== file?.path).map((item) => remove(item.path)))
    const left = (await listed()).filter((item) => item.path !== file?.path)
    // With `names` set, the key is already a new one.
    if (!names) keyless = removeKey(options.userData())
    if (!keyless) left.push(null)
    if (!forgetPast(folder)) left.push(null)
    if (!left.length) await fsp.rmdir(folder).catch(() => {})
    record('info', 'audit', 'journal-cleared', { d: { complete: !left.length } })
    return !left.length
  }

  async function status() {
    open()
    const files = await listed()
    const days = files.flatMap((item) => JOURNAL_FILE.exec(item.name)?.[1] ?? []).sort()
    return { on, bytes: files.reduce((sum, item) => sum + item.size, 0), files: files.length, since: days[0] ?? null, failure }
  }

  /** The end of the app, or of the profile: nothing is written after it. */
  function close({ write = true } = {}) {
    if (closed) return
    if (write && on) { figures(); flushSync() }
    closed = true
    generation += 1
    forget()
    if (tidyTimer) { clearTimer(tidyTimer); tidyTimer = null }
  }

  return {
    start, record, time, merge, detail, detailed, news, open, setOn, clear, status, close, flush, flushSync, tidy, pseudonyms, redactor,
    /** Closes the hour's figures now, for a moment after which there may be none. */
    figures() { if (on && !closed) { figures(); void flush() } },
    /** The write that is running, if any. */
    settled: () => writing ?? Promise.resolve(),
    active: () => on !== false && !closed,
    folder: () => folder || journalFolder(options.userData()),
  }
}

module.exports = { AREAS, JOURNAL_FILE, JOURNAL_ON_BY_DEFAULT, LIMITS, METRICS_FILE, choiceFile, createJournal, journalFolder, readChoice }
