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

/** The name a program gives itself: letters, digits and a little more, so that it cannot pretend to be anything else. */
const nameOf = (client) => {
  const word = (value) => (typeof value === 'string' ? value.normalize('NFKC').replace(/[^\p{L}\p{N} ._/()-]/gu, '').trim().slice(0, 40) : '')
  return [word(client?.name), word(client?.version)].filter(Boolean).join(' ')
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

function createAccessLog({ userData, now = Date.now, limits = LIMITS }) {
  const folder = accessFolder(userData)
  const days = () => { try { return fs.readdirSync(folder).filter((name) => DAY_FILE.test(name)).sort() } catch { return [] } }

  /** On the disk when it returns; throws when it is not. */
  function write(entry) {
    const at = now()
    const line = `${JSON.stringify({ t: at, ...entry })}\n`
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
    const oldest = `${dayOf(now() - limits.days * 86_400_000)}.jsonl`
    let total = 0
    for (const name of days().reverse()) {
      const file = path.join(folder, name)
      try {
        total += fs.statSync(file).size
        if (name !== today && (name < oldest || total > limits.totalBytes)) fs.unlinkSync(file)
      } catch { /* another time */ }
    }
  }

  /** The newest lines first, for Settings. */
  function recent(count = 100) {
    const found = []
    for (const name of days().reverse()) {
      let lines = []
      try { lines = fs.readFileSync(path.join(folder, name), 'utf8').split('\n') } catch { continue }
      for (const line of lines.reverse()) {
        if (!line) continue
        let item
        try { item = JSON.parse(line) } catch { continue }
        if (Number.isSafeInteger(item?.t) && KINDS.has(item.k)) found.push(item)
        if (found.length >= count) return found
      }
    }
    return found
  }

  return {
    write, tidy, recent,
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

module.exports = { LIMITS, accessFolder, createAccessLog, nameOf, optionsOf }
