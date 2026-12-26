'use strict'

// Runs one tool after the other on one profile. It lives in the worker of runner.cjs and keeps what it has read, so a
// second call on a big vault is quick.

const { AuditError, NOTE_ID, TEXT_ID, checkArgs, createCleaner, createNames, envelope, sealOf, unreadable } = require('./core.cjs')
const { parts, rootOf } = require('./readonly.cjs')
const { version } = require('./own-words.cjs')
const { secretsOf } = require('./settings-classes.cjs')
const { toolOf } = require('./tools.cjs')
const { createPicture } = require('./vault-audit.cjs')
const { askApp, readEndpoint } = require('./live-client.cjs')
const { readAliases, readConversions } = require('./readers/conversions.cjs')
const { createJournalReader } = require('./readers/journal.cjs')
const { readConfig, readEnvironment, readLeftBehind, readLinkedFolders, readSyncState, readUpdates } = require('./readers/profile.cjs')
const { createContents, notesOf, scan, spellingsOf } = require('./readers/vault.cjs')

/** How old the list of files may be when a call does not need the newest. */
const SCAN_MS = 20_000
/** For how long a list that took more than one call goes on. */
const GO_ON_MS = 15 * 60_000
/** The longest time a list that took long is used again. */
const SLOW_MS = 10 * 60_000
const UNIT = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }
const cleanPath = (value) => value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '').normalize('NFC')

function createReader({ userData, now: clock = Date.now }) {
  const journalReader = createJournalReader(userData)
  const contents = createContents()
  let vault = null

  const lookAt = async (config, late, fresh, budgetMs) => {
    const age = vault?.root === config.root ? Math.abs(clock() - vault.at) : Infinity
    // On a slow disk the list alone can take longer than a call: the next one goes on with it.
    const unfinished = vault?.scanned.truncated === 'time'
    // Where the list takes a good part of a call, one with the newest list each time would never get to the notes.
    const slow = vault && vault.took > budgetMs / 4 && age < Math.min(SLOW_MS, 20 * vault.took)
    if (!unfinished && (fresh ? slow : age < SCAN_MS || slow)) return vault
    const began = performance.now()
    const linked = readLinkedFolders(userData, config.root)
    const places = JSON.stringify(linked.map)
    const from = unfinished && age < GO_ON_MS && vault.places === places ? vault.scanned : null
    const scanned = await scan({ root: config.root, map: linked.map, late, from })
    vault = { root: config.root, at: clock(), took: performance.now() - began + (from ? vault.took : 0), places, scanned, linkError: linked.error, ...notesOf(scanned.files), ids: null }
    return vault
  }

  /** What a tool wants to leave (kept.cjs): bytes, always with names in them, or text, one line per row, everything cleaned once more. The first line says what it is, the last one of a snapshot is its seal (report-tools.cjs). */
  const fileOf = ({ kind, rows, bytes }, names, redactor, wanted) => {
    if (bytes) return { kind, names: true, bytes }
    const body = rows.map((row) => JSON.stringify(redactor.value(row)))
    if (wanted) body.push(JSON.stringify({ names: Object.fromEntries(Object.entries(names.listFor(body.join('\n'))).map(([id, value]) => [id, redactor.text(value, 1100)])) }))
    const text = `${body.join('\n')}\n`
    return { kind, names: wanted, text: kind === 'snapshot' ? text + sealOf(text, names) : text }
  }

  /**
   * `onLogged()`: the app has written this call into the access log. `onFile(file)`: what the tool wants to leave for
   * later; nothing here writes it.
   */
  async function run(name, given, { budgetMs = 25_000, stopped = () => false, via, who, onLogged = () => {}, onFile = () => {} } = {}) {
    const tool = toolOf(name)
    if (!tool) throw new AuditError('not-found', 'No such tool.', 'help lists them')
    const args = checkArgs(tool, given)
    const now = clock()
    const until = performance.now() + budgetMs
    const late = () => performance.now() > until || stopped()
    parts.late = late
    try { return await runIn({ tool, args, now, late, budgetMs, stopped, via, who, onLogged, onFile }) } finally { if (parts.late === late) parts.late = () => false }
  }

  async function runIn({ tool, args, now, late, budgetMs, stopped, via, who, onLogged, onFile }) {
    const { name } = tool
    const config = readConfig(userData)
    let current = null
    let ids = null
    const names = createNames(userData, (id) => ids?.get(id))
    const redactor = createCleaner(secretsOf(config.settings), names.pseudonyms)
    const once = (work) => { let value; let done = false; return () => { if (!done) { value = work(); done = true } return value } }
    let read = null
    const journal = () => (read ??= journalReader.read())
    /** Every start of the app the journal knows, with its version. */
    const starts = once(() => journal().events.filter((item) => item.a === 'app' && item.e === 'start').map((item) => ({ t: item.t, s: item.s, version: version(item.d?.version) })))

    const look = async (fresh) => {
      if (!config.root) return null
      if (!current) {
        current = await lookAt(config, late, fresh, budgetMs)
        // Every spelling of a note leads to it. A file that is there under a name keeps that name.
        if (!current.ids) {
          current.ids = new Map()
          const { pseudonyms } = names
          for (const note of current.notes.values()) for (const spelling of spellingsOf(note)) if ((!current.notes.has(spelling) && !current.scanned.files.has(spelling)) || spelling === note.companion?.path) current.ids.set(pseudonyms.note(spelling), note.path)
          for (const { from, to } of readAliases(config.root).entries) if (current.notes.has(to) && !current.notes.has(from) && !current.scanned.files.has(from)) current.ids.set(pseudonyms.note(from), to)
        }
        ids = current.ids
      }
      return current
    }
    const picture = async ({ optional = false, fresh = false } = {}) => {
      const found = await look(fresh)
      if (!found) {
        if (optional) return null
        if (config.error) throw unreadable('The settings', config.error, true)
        throw new AuditError('not-found', config.chosen ? 'The vault cannot be reached.' : 'No vault is chosen.')
      }
      return createPicture({ scanned: found.scanned, notes: found.notes, families: found.families, contents: contents.during(late), conversions: readConversions(config.root, late), sync: readSyncState(userData, config.root), settings: config.settings, left: readLeftBehind(userData), linkError: found.linkError, late, now })
    }
    const timeOf = (value, end = false) => {
      const span = /^(\d{1,4})([mhdw])$/u.exec(value)
      if (span) return now - Number(span[1]) * UNIT[span[2]]
      if (value === 'last-start') { const last = starts().at(-1); if (last) return last.t; throw new AuditError('not-found', 'The journal has no start of the app.') }
      if (value === 'last-update') {
        const list = starts().filter((item) => item.version)
        for (let index = list.length - 1; index > 0; index -= 1) if (list[index].version !== list[index - 1].version) return list[index].t
        throw new AuditError('not-found', 'The journal has seen only one version.')
      }
      const at = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]{4,12}(?:Z|[+-]\d{2}:?\d{2})?)?$/u.test(value) ? Date.parse(value.length === 10 ? `${value}T${end ? '23:59:59.999' : '00:00'}` : value) : NaN
      if (!Number.isFinite(at)) throw new AuditError('bad-request', 'since and until: an ISO time, or 30m, 2h, 3d, 2w, last-start, last-update')
      return at
    }
    const ctx = {
      args, names, redactor, now, late, config, journal, starts, profile: rootOf(userData),
      /** The same after new lines came. */
      journalAgain: () => { read = null; return journal() },
      appListens: () => readEndpoint(userData) !== null,
      /** Asks the running app for this tool, once. `more`: what the tool itself has to say beside the options. */
      live: async (more) => {
        try {
          const value = await askApp({ userData, tool: name, args, more, via, who, stopped })
          onLogged()
          return value
        } catch (error) { if (error?.logged === true) onLogged(); throw error }
      }, picture, timeOf,
      /** Reads the list of notes so that ids of the journal turn into those of the vault. */
      known: () => look(false),
      range: ({ since, until: end }) => [since === undefined ? -Infinity : timeOf(since), end === undefined ? now : timeOf(end, true)].map((value) => Math.max(value, 0)),
      versions: () => { const seen = new Map(); for (const item of starts()) if (item.version && !seen.has(item.version)) seen.set(item.version, new Date(item.t).toISOString()); return [...seen].slice(-20).map(([version, since]) => ({ version, since })) },
      updates: once(() => readUpdates(userData)),
      environment: () => readEnvironment(userData, config.root, late),
      idOf: (value) => (NOTE_ID.test(value) ? names.id(value) : names.path(cleanPath(value))),
      noteOf: (view, value) => {
        const wanted = NOTE_ID.test(value) ? names.id(value) : names.path(cleanPath(value))
        const direct = NOTE_ID.test(value) ? null : view.notes.get(cleanPath(value))
        const note = direct ?? [...view.notes.values()].find((item) => names.path(item.path) === wanted)
        if (!note && view.truncated === 'time') throw new AuditError('timeout', 'The list of files is not complete yet.', 'The same call again goes further.')
        if (!note) throw new AuditError('not-found', 'No such note in the vault now.', 'log_search with this note shows what the journal knows of it')
        return note
      },
      folderOf: (view, value) => {
        const folders = new Set()
        for (const at of view.files.keys()) for (let index = at.indexOf('/'); index > 0; index = at.indexOf('/', index + 1)) folders.add(at.slice(0, index))
        const wanted = cleanPath(value)
        const found = TEXT_ID.test(value) ? [...folders].find((item) => names.pseudonyms.text(item) === value) : [...folders].find((item) => item.normalize('NFC') === wanted)
        if (!found && view.truncated === 'time') throw new AuditError('timeout', 'The list of files is not complete yet.', 'The same call again goes further.')
        if (!found) throw new AuditError('not-found', 'No such folder in the vault.')
        return found
      },
    }
    const result = await tool.run(ctx)
    const answer = envelope({ tool: name, result, args, names, redactor, now })
    if (result.file) onFile(fileOf(result.file, names, redactor, args.names === true))
    return answer
  }
  return { run }
}

module.exports = { createReader }
