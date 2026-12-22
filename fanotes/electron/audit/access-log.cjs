'use strict'

// What an agent asked for, on this device: one JSON line per call in <profile>/.audit/access, plus a line for every start
// and end of the access. The tools write it themselves before an answer goes out, and without a line there is no answer.
// It holds which tool, which options and how much, never what was asked or answered in words.
//
// Line: { t: ms, s: session id, k: 'start'|'end'|'call', … }
//   start: until · end: reason
//   call: tool, o: options, names: asked for names, ok, code?, b: size of the answer, ms, via: 'mcp'|'cli', who?: the
//   agent's own name for itself

const fs = require('node:fs')
const path = require('node:path')
const { longPast } = require('./past.cjs')
const { NOTE_ID, TEXT_ID, auditFolder } = require('./pseudonyms.cjs')

const LIMITS = Object.freeze({
  /** One day's file. Full, there are no more answers that day: whoever asks in a loop must not push out what is older. */
  dayBytes: 2 * 1024 * 1024,
  totalBytes: 6 * 1024 * 1024,
  days: 90,
})
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/u
const KINDS = new Set(['start', 'end', 'call'])

const accessFolder = (userData) => path.join(auditFolder(userData), 'access')
const two = (value) => String(value).padStart(2, '0')
/** The day on the owner's clock. */
const dayOf = (time) => { const date = new Date(time); return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}` }

const MOST_NAME = 40
/** These answer with the text of notes, others when they are asked for it (`text`). */
const WITH_TEXT = new Set(['note_content', 'vault_search'])
/** The latest time a date can hold. */
const LAST_TIME = 8.64e15

/** The name a program gives itself: letters, digits and a little more, so that it cannot pretend to be anything else. */
const nameOf = (client) => {
  const word = (value) => (typeof value === 'string' ? value.normalize('NFKC').replace(/[^\p{L}\p{N} ._/()-]/gu, '').trim() : '')
  return [word(client?.name), word(client?.version)].filter(Boolean).join(' ').slice(0, MOST_NAME).trim()
}
/** Options as they were, except words that somebody typed: those are only `…`. */
const optionsOf = (tool, args) => {
  const out = {}
  for (const [name, rule] of Object.entries(tool.params)) {
    const value = args && typeof args === 'object' && Object.hasOwn(args, name) ? args[name] : undefined
    if (value === undefined || value === null) continue
    const plain = rule.type === 'boolean' ? typeof value === 'boolean'
      : rule.type === 'integer' ? Number.isInteger(value)
        : rule.type === 'enum' ? rule.values.includes(value)
          : rule.type === 'list' ? Array.isArray(value) && value.length <= 40 && value.every((item) => rule.values.includes(item))
            : NOTE_ID.test(value) || TEXT_ID.test(value)
    out[name] = plain ? value : '…'
  }
  return out
}

/** One line of a file as Settings may use it; null when it is none. Whatever stands in the file, only these kinds of values come out. */
const cleanOf = (line) => {
  let item
  try { item = JSON.parse(line) } catch { return null }
  if (!Number.isSafeInteger(item?.t) || item.t <= 0 || item.t > LAST_TIME || !KINDS.has(item.k)) return null
  const entry = { t: item.t, s: typeof item.s === 'string' ? item.s.slice(0, 16) : '', k: item.k }
  if (item.k === 'start') return entry
  if (item.k === 'end') return { ...entry, reason: typeof item.reason === 'string' ? item.reason.slice(0, 40) : '' }
  const who = nameOf({ name: item.who })
  return {
    ...entry, tool: typeof item.tool === 'string' && /^[a-z_]{1,40}$/u.test(item.tool) ? item.tool : '?', ok: item.ok === true, names: item.names === true, text: WITH_TEXT.has(item.tool) || item.o?.text === true,
    b: Number.isSafeInteger(item.b) && item.b > 0 ? item.b : 0, n: 1, ...(who ? { who } : {}),
  }
}

/**
 * The lines for Settings, the newest first. Equal calls that follow each other are one line with their number `n`. After
 * `newest` lines the rest is put together within each access: the reads of note text by tool, everything else as one
 * line `k: 'more'`. No start, no end and no read of note text is ever left out.
 */
function summaryOf(entries, newest) {
  const rows = []
  // A name that is not that of all of them is left out.
  const add = (row, entry) => { row.n += 1; row.b += entry.b; if (row.who !== entry.who) delete row.who }
  let buckets = new Map()
  for (const entry of entries) {
    if (entry.k !== 'call') { rows.push(entry); buckets = new Map(); continue }
    const isText = entry.ok && entry.text
    const key = JSON.stringify([entry.s, entry.tool, entry.ok, entry.names, entry.text, entry.who])
    const last = rows.at(-1)
    if (last?.key === key) { add(last, entry); continue }
    if (rows.length < newest) { rows.push({ ...entry, key }); continue }
    // Without the name: a program can call itself something else at every call.
    const bucket = isText ? JSON.stringify([entry.s, entry.tool, entry.names, entry.text]) : 'more'
    if (buckets.has(bucket)) { add(buckets.get(bucket), entry); continue }
    const row = isText ? { ...entry, key } : { t: entry.t, s: entry.s, k: 'more', b: entry.b, n: 1 }
    buckets.set(bucket, row)
    rows.push(row)
  }
  return rows.map(({ key: _key, ...row }) => row)
}

function createAccessLog({ userData, now = Date.now, limits = LIMITS }) {
  const folder = accessFolder(userData)
  const days = () => { try { return fs.readdirSync(folder).filter((name) => DAY_FILE.test(name)).sort() } catch { return [] } }

  /** On the disk when it returns; throws when it is not. */
  function write(entry) {
    const at = now()
    // On a line of its own: a full disk or a crash may have cut the one before.
    const line = `\n${JSON.stringify({ t: at, ...entry })}\n`
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    if (fs.lstatSync(folder).isSymbolicLink()) throw new Error('The folder of the access log is a link.')
    const { O_APPEND, O_CREAT, O_WRONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants
    const handle = fs.openSync(path.join(folder, `${dayOf(at)}.jsonl`), O_APPEND | O_CREAT | O_WRONLY | O_NOFOLLOW | O_NONBLOCK, 0o600)
    try {
      const info = fs.fstatSync(handle)
      if (!info.isFile() || info.nlink !== 1) throw new Error('The access log is not a file of its own.')
      // Its end is always written: there is only one.
      if (entry.k === 'call' && info.size + line.length > limits.dayBytes) throw new Error('The access log of today is full.')
      const bytes = Buffer.from(line)
      if (fs.writeSync(handle, bytes) !== bytes.length) throw new Error('The access log could not be written.')
    } finally { fs.closeSync(handle) }
  }

  /** Files past their time, then the oldest while there is too much. Never the one of today. */
  function tidy() {
    const today = `${dayOf(now())}.jsonl`
    const names = days().reverse()
    // The day itself counts in full.
    const past = longPast(folder, names.map((name) => { const [year, month, day] = name.split(/[-.]/u).map(Number); return { id: name, over: now() - new Date(year, month - 1, day + 1 + limits.days).getTime() } }), now())
    let total = 0
    for (const name of names) {
      const file = path.join(folder, name)
      try {
        total += fs.statSync(file).size
        if (name !== today && (past.has(name) || total > limits.totalBytes)) fs.unlinkSync(file)
      } catch { /* another time */ }
    }
  }

  /** For Settings: what is in the log, without holding up the app. */
  async function shown(newest = 60) {
    const entries = []
    const oldest = now() - limits.days * 86_400_000
    for (const name of days().reverse()) {
      let text = ''
      try { text = await fs.promises.readFile(path.join(folder, name), 'utf8') } catch { continue }
      const lines = text.split('\n')
      for (let index = lines.length - 1, count = 1; index >= 0; index -= 1) {
        const entry = lines[index] ? cleanOf(lines[index]) : null
        if (!entry) continue
        if (entry.t >= oldest) entries.push(entry)
        if ((count += 1) % 2000 === 0) await new Promise((done) => setImmediate(done))
      }
    }
    return summaryOf(entries, newest)
  }

  return {
    write, tidy, shown,
    started: (session) => write({ s: session.id, k: 'start', until: session.until }),
    ended: (session, reason) => write({ s: session.id, k: 'end', reason }),
    call: ({ session, tool, args, answer, ms, via, client }) => {
      const who = nameOf(client)
      write({
        s: session?.id ?? '', k: 'call', tool: tool.name, o: optionsOf(tool, args), names: args?.names === true, ok: answer.ok === true,
        ...(answer.ok ? {} : { code: answer.error?.code }), b: Buffer.byteLength(JSON.stringify(answer)), ms: Math.round(ms), via, ...(who ? { who } : {}),
      })
    },
  }
}

module.exports = { LIMITS, WITH_TEXT, accessFolder, createAccessLog, nameOf, optionsOf, summaryOf }
