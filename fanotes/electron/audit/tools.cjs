'use strict'

// What an agent can ask. One entry per tool: the command line, MCP and the help are made from this table. `run` gets
// `{ args, names, late, … }` (see reader.cjs) and returns `{ data, … }` for core.cjs `envelope`. Tools only read; one that
// would change a file, a setting or the vault does not belong here. Those that ask the running app: live-tools.cjs.
//
// Whatever a file says stands outside `userContent` only as one of the app's own words (own-words.cjs), a number, a time,
// a version, a checksum or a pseudonym. Everything else is somebody's text, also in the journal.

const { createHash } = require('node:crypto')
const { describeSettings, settingClass } = require('./settings-classes.cjs')
const { AuditError, NOTE_ID, TEXT_ID, unreadable } = require('./core.cjs')
const { DAY, GROUPS, KINDS, between, performanceOf, series, seriesList } = require('./figures.cjs')
const { LEVELS } = require('./readers/journal.cjs')
const { AREAS } = require('./journal.cjs')
const { isOwn, isSystemCode, own, version } = require('./own-words.cjs')
const { CHECKS, integrityOf, kindOf, logicalOf, runCheck } = require('./vault-audit.cjs')
const { PLACEHOLDER_PREVIEW_SOURCE } = require('../fanote-store.cjs')
const { passing, readJson, rootOf, sizeOf, statOf, unknownNow } = require('./readonly.cjs')
const { time } = require('./readers/profile.cjs')
const { sha256 } = require('./readers/vault.cjs')

const iso = (at) => new Date(at).toISOString()
const count = (list, of) => { const out = {}; for (const item of list) { const key = of(item) ?? 'unknown'; out[key] = (out[key] ?? 0) + 1 } return out }
/** The redactor takes no more of one text (redact.cjs MAX_TEXT). */
const SEARCHED = 1_000_000
const RANK = { high: 0, medium: 1, low: 2, info: 3 }

const NAMES = { type: 'boolean', about: 'Also give the names behind the pseudonyms (under userContent.names).' }
const TEXT = { type: 'boolean', about: 'Also names and the text of notes, as they are.' }
const LIMIT = (def, max = 500) => ({ type: 'integer', min: 1, max, default: def, about: 'Rows at most.' })
const CURSOR = { type: 'string', max: 80, pattern: /^[A-Za-z0-9._:-]+$/u, hint: 'the "next" of the answer before', about: 'Go on where the last answer ended: its "next".' }
const SINCE = (def) => ({ type: 'string', max: 40, ...(def ? { default: def } : {}), about: 'From when: ISO time, or 30m, 2h, 3d, 2w, last-start, last-update.' })
const UNTIL = { type: 'string', max: 40, about: 'Until when: as since.' }
const NOTE = (required) => ({ type: 'string', required, about: 'A note: its pseudonym n-… from another answer, or its path in the vault.' })
const FOLDER = { type: 'string', about: 'Only this folder of the vault (path or pseudonym x-…), with everything below.' }

/** What the error text of a conversion begins with (fanote-convert.cjs `item.error`): its own word, or a code of the system. */
const errorWord = (text) => { const code = /^[A-Za-z][A-Za-z0-9_-]{2,40}(?=:|$)/u.exec(text)?.[0]; return code === 'read-only' || isSystemCode(code) ? code : 'see-text' }

/** Offset paging for lists that are built anew with every call. */
const page = (all, { cursor, limit }, rows, rest = {}) => {
  const from = cursor === undefined ? 0 : Number(/^o(\d{1,7})$/u.exec(cursor)?.[1] ?? NaN)
  if (Number.isNaN(from)) throw new AuditError('bad-request', 'cursor: not from this tool')
  const part = all.slice(from, from + limit)
  return { data: { ...rest, total: all.length, [rows]: part }, rows, cursors: part.map((_, index) => `o${from + index + 1}`), next: from + part.length < all.length ? `o${from + part.length}` : null }
}

// ---------------------------------------------------------------- journal

const TIME = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z?)?$/u
/** Whether a value may stand outside `userContent`. */
const isPlain = (value) => {
  if (typeof value === 'string') return value === '' || isOwn(value) || NOTE_ID.test(value) || TEXT_ID.test(value) || /^#?[0-9a-f]{3,64}$/iu.test(value) || TIME.test(value) || version(value) !== null
  return value && typeof value === 'object' ? Object.entries(value).every(([key, item]) => (Array.isArray(value) || isOwn(key)) && isPlain(item)) : true
}
/** `n1`, `p2`, `c1`: the parts put into a sentence. */
const PART = /^[a-z]\d{1,2}$/u
/** What an entry of the journal says, in two parts: the words of the app, and the rest under `userContent`. */
const said = (names, item) => {
  const details = {}
  const content = {}
  for (const [key, value] of Object.entries(item.d ?? {}).slice(0, 20)) {
    // `key` is the name of a setting there; under that word the redactor would blank it.
    const name = key === 'key' ? 'setting' : key
    const shown = typeof value === 'string' ? names.id(value) : value
    if ((isOwn(key) || PART.test(key)) && isPlain(shown)) details[name] = shown
    else content[name] = shown
  }
  if (!isOwn(item.e)) content.event = item.e
  if (item.c && !isOwn(item.c)) content.code = item.c
  return { event: own(item.e), ...(item.c ? { code: own(item.c) } : {}), ...(Object.keys(details).length ? { details } : {}), ...(Object.keys(content).length ? { userContent: content } : {}) }
}
const rowOf = (names, item) => {
  const { event, ...rest } = said(names, item)
  return { at: iso(item.t), start: item.s, level: item.l, area: item.a, event, ...(item.n ? { note: names.id(item.n) } : {}), ...(item.ms !== undefined ? { ms: item.ms } : {}), ...(item.b !== undefined ? { bytes: item.b } : {}), ...rest }
}
const about = (names, item, id) => [item.n, ...Object.values(item.d ?? {})].some((value) => typeof value === 'string' && NOTE_ID.test(value) && names.id(value) === id)
const FILTERS = {
  level: { type: 'enum', values: LEVELS, about: 'This level and worse.' },
  areas: { type: 'list', values: [...AREAS], about: 'Only these areas.' },
  note: NOTE(false),
}
const filterOf = (ctx, args) => {
  const id = args.note === undefined ? null : ctx.idOf(args.note)
  const worst = args.level ? LEVELS.indexOf(args.level) : LEVELS.length
  return (item) => LEVELS.indexOf(item.l) <= worst && (!args.areas?.length || args.areas.includes(item.a)) && (id === null || about(ctx.names, item, id))
}
/** Time, start and number: a place in the journal that new lines do not move. */
const placeOf = (item) => `${item.t}.${item.s}.${item.q}`
const orderOf = (item) => [item.t, item.s, item.q]
const compare = (left, right) => { for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1; return 0 }
const placed = (all, { cursor, limit, order }, rows, row, rest) => {
  const list = order === 'oldest' ? all : [...all].reverse()
  let from = 0
  if (cursor !== undefined) {
    const [t, s, q] = cursor.split('.')
    if (!/^-?\d+$/u.test(t) || !s || !/^\d+$/u.test(q)) throw new AuditError('bad-request', 'cursor: not from this tool')
    const at = [Number(t), s, Number(q)]
    from = list.findIndex((item) => (order === 'oldest' ? compare(orderOf(item), at) > 0 : compare(orderOf(item), at) < 0))
    if (from < 0) from = list.length
  }
  const part = list.slice(from, from + limit)
  return { data: { ...rest, total: all.length, [rows]: part.map(row) }, rows, cursors: part.map(placeOf), next: from + part.length < list.length ? placeOf(part.at(-1)) : null }
}

/** Errors of the same kind and place are one group. */
const errorGroups = (ctx, events) => {
  const versions = new Map(ctx.starts().map((item) => [item.s, item.version]))
  const groups = new Map()
  for (const item of events) {
    if (item.l === 'info' || item.l === 'debug' || item.a === 'audit') continue
    const id = item.d?.hash ? `${item.a}.${item.e}.${item.d.hash}` : [item.a, item.e, item.c, item.d?.call ?? item.d?.during ?? item.d?.msg ?? item.d?.reason].filter(Boolean).join('.')
    let group = groups.get(id)
    if (!group) groups.set(id, group = { level: item.l, area: item.a, event: own(item.e), count: 0, first: iso(item.t), last: '', versions: new Set(), notes: new Set(), item })
    group.count += 1
    group.last = iso(item.t)
    group.item = item
    if (versions.get(item.s)) group.versions.add(versions.get(item.s))
    if (item.n && group.notes.size < 5) group.notes.add(ctx.names.id(item.n))
  }
  return [...groups.values()].map(({ item, versions: seen, notes, ...group }) => ({ ...group, versions: [...seen], ...(notes.size ? { notes: [...notes] } : {}), ...said(ctx.names, item) }))
    .sort((left, right) => LEVELS.indexOf(left.level) - LEVELS.indexOf(right.level) || right.count - left.count || (left.last < right.last ? 1 : -1))
}
const journalState = (journal) => ({ on: journal.on, from: journal.events.length ? iso(journal.events[0].t) : null, to: journal.events.length ? iso(journal.events.at(-1).t) : null, figuresFrom: journal.figures.length ? iso(journal.figures[0].at) : null, lines: journal.events.length, bytes: journal.bytes, ...(journal.broken ? { cutLines: journal.broken } : {}), ...(journal.unreadable ? { unreadableFiles: journal.unreadable } : {}) })
/** Numbers missing inside a start: lines that were lost. Those missing at its beginning can be deleted by age. */
const lostLines = (events) => {
  const starts = new Map()
  for (const item of events) { const seen = starts.get(item.s) ?? { low: item.q, high: item.q, count: 0 }; seen.low = Math.min(seen.low, item.q); seen.high = Math.max(seen.high, item.q); seen.count += 1; starts.set(item.s, seen) }
  let lost = 0
  for (const { low, high, count: number } of starts.values()) lost += high - low + 1 - number
  return lost
}

// ---------------------------------------------------------------- sync

/** `not-seen`: in a folder nobody can look into now. */
const NOTE_STATES = ['synced', 'changed', 'new', 'gone', 'not-seen', 'pending-delete', 'held', 'conflict', 'uploading']
/** File by file: what is on the disk against what the sync knew at its last round. */
const syncRows = (ctx, picture) => {
  const { sync } = picture
  const rows = []
  const conflicts = new Set(sync.conflicts.map((item) => item.copyPath))
  const held = new Set(sync.skipped.filter((item) => item.held && item.id).map((item) => item.id))
  const uploads = new Set(sync.uploads.map((item) => item.path))
  const deleted = new Set(sync.pendingDeletes)
  const base = new Map([...sync.files].map(([name, item]) => [name.normalize('NFC'), item]))
  const here = new Set()
  for (const file of picture.files.values()) {
    const name = file.path.normalize('NFC')
    here.add(name)
    const known = base.get(name)
    if (!known && file.path.startsWith('.fanotes/')) continue
    const state = uploads.has(file.path) ? 'uploading' : conflicts.has(file.path) ? 'conflict' : !known ? 'new' : held.has(known.id) ? 'held' : known.size !== file.size || Math.abs((known.mtimeMs ?? 0) - file.mtimeMs) > 1 ? 'changed' : 'synced'
    rows.push({ file: file.path, state, bytes: file.size, modified: iso(file.mtimeMs), ...(known ? { revision: known.revision } : {}) })
  }
  for (const [name, known] of base) if (!here.has(name)) rows.push({ file: name, state: deleted.has(name) ? 'pending-delete' : picture.unseenUnder([name]) ? 'not-seen' : 'gone', revision: known.revision })
  return rows
}
const needSync = (picture) => {
  if (!picture.sync?.found) throw new AuditError('not-found', 'This vault has never been synced on this device.')
  if (picture.sync.error) throw unreadable('The record of the sync', picture.sync.error)
}
const syncSummary = (ctx, picture) => {
  const { sync, settings } = picture
  if (!sync?.found) return { synced: false }
  if (sync.error) return { synced: true, error: sync.error }
  const rows = syncRows(ctx, picture)
  const messages = ctx.journal().events.filter((item) => item.a === 'sync' && item.e === 'message')
  const last = messages.filter((item) => /^Sync (?:abgeschlossen|fehlgeschlagen)/u.test(item.d?.msg ?? '')).at(-1)
  return {
    synced: true, on: settings.syncVaultEnabled !== false, automatic: settings.syncAutomatic !== false, account: sync.account ? ctx.names.other(sync.account) : null, lastSyncAt: sync.lastSyncAt, signedOut: sync.signedOut, otherVault: sync.otherVault,
    files: sync.files.size, bytes: [...sync.files.values()].reduce((sum, item) => sum + (item.size ?? 0), 0), states: count(rows, (row) => row.state),
    waitingFromServer: sync.skipped.length, held: sync.skipped.filter((item) => item.held).length, pendingDeletes: sync.pendingDeletes.length, pendingRenames: sync.pendingRenames.length, unfinishedUploads: sync.uploads.length, conflictsRecorded: sync.conflicts.length,
    keptOnThisDevice: sync.excluded.length, withoutAttachments: sync.withoutAttachments, roundsWithRemovedFiles: sync.removedRounds, ...(last ? { lastRound: rowOf(ctx.names, last) } : {}),
  }
}

/** Why there is no picture of a vault. */
const noVault = (config) => config.error ?? (config.chosen ? 'cannot-be-reached' : 'none-chosen')

// ---------------------------------------------------------------- vault

/** Findings name paths; here they become pseudonyms. Entry names inside an archive can be a person's too. */
const PATHS = ['note', 'file', 'beside', 'of', 'target', 'to']
const OLD = ['was', 'alias']
const STANDARD = new Set(['note.md', 'note.famd', 'document.pdf', 'side-pages.famd', 'preview.pdf', 'story.json', 'manifest.json', 'mimetype'])
const entryName = (names, entry) => (STANDARD.has(entry) ? entry : names.other(entry))
const findingOf = (names, item) => {
  const out = { ...item }
  for (const key of PATHS) if (typeof out[key] === 'string') out[key] = names.path(out[key])
  for (const key of OLD) if (typeof out[key] === 'string') out[key] = names.old(out[key])
  if (Array.isArray(out.aliases)) out.aliases = out.aliases.slice(0, 20).map(names.old)
  for (const key of ['notes', 'files']) if (Array.isArray(out[key])) out[key] = out[key].slice(0, 20).map(names.path)
  if (out.folder !== undefined) out.folder = names.other(out.folder)
  if (out.entry) out.entry = entryName(names, out.entry)
  return out
}
/** `not-read`: the time of the call was over before this archive. */
const kindWord = (picture, note) => kindOf(picture, note) ?? (note.form === 'archive' && picture.contents.head(note.file).error === 'no-time' ? 'not-read' : 'unknown')
const inFolder = (folder) => (folder === null ? () => true : (at) => at.startsWith(`${folder}/`))
const touches = (item, inside) => [...PATHS.map((key) => item[key]), ...OLD.map((key) => item[key]), ...(item.notes ?? []), ...(item.files ?? []), item.folder].some((at) => typeof at === 'string' && inside(at))
const noteRow = (ctx, picture, note) => ({ note: ctx.names.path(note.path), kind: kindWord(picture, note), form: note.form, bytes: note.size, modified: iso(note.mtimeMs), ...(note.companion ? { handwritingBeside: true } : {}), ...(note.shared ? { shared: true } : {}) })

/** Runs checks one after the other while there is time; the rest is named. */
async function runChecks(ctx, picture, ids, folder = null) {
  const done = []
  const missed = []
  const inside = inFolder(folder)
  for (const id of ids) {
    if (picture.late()) { missed.push({ check: id, why: 'no-time' }); continue }
    if (id === 'sync-gap' && picture.sync?.error) { missed.push({ check: id, why: picture.sync.error }); continue }
    if (id === 'sync-gap' && !picture.sync?.lastSyncAt) { missed.push({ check: id, why: 'no-sync-record' }); continue }
    if (id === 'sync-gap' && picture.settings.syncVaultEnabled === false) { missed.push({ check: id, why: 'sync-off' }); continue }
    const { found, silent, complete } = await runCheck(id, picture)
    if (silent) missed.push({ check: id, why: 'part-not-seen' })
    const kept = folder === null ? found : found.filter((item) => touches(item, inside))
    kept.sort((left, right) => RANK[left.severity] - RANK[right.severity])
    done.push({ check: id, found: kept, complete })
  }
  return { done, missed }
}
const whole = (picture) => !picture.truncated && !picture.late()
/** For answers about the vault: folders nobody can look into now are in none of the numbers and lists. */
const unseen = (picture) => (picture.unseen ? { notChecked: [{ check: 'vault', why: 'part-not-seen' }] } : {})
/** Why an answer is not complete, and what helps. */
const cutShort = (picture) => (picture.truncated === 'files' ? { hint: 'The vault has more files than the audit looks at. Ask for a folder.' } : whole(picture) ? {} : { hint: 'The time was not enough. What was read is kept: the same call again goes further.' })
const checkRow = ({ check, found, complete }) => ({ check, severity: found[0]?.severity ?? 'ok', count: found.length, codes: count(found, (item) => item.code), ...(complete ? {} : { complete: false }) })

const integrity = async (ctx, notes, onProblem) => {
  let checked = 0
  let bytes = 0
  let busy = 0
  let last = null
  for (const note of notes) {
    // One note in every call, so that a slow disk cannot keep it at the same place.
    if (last && ctx.late()) return { checked, bytes, busy, last, done: false }
    const { problems, gone, busy: moving } = await integrityOf(note)
    last = note
    if (gone) continue
    if (moving) { busy += 1; continue }
    checked += 1
    bytes += note.extension === '.pdf' ? Math.min(note.size, 3072) : note.size
    // One archive can have thousands of broken entries: the first ones say it, and an answer always holds a whole note.
    for (const item of problems.slice(0, 20)) onProblem({ severity: 'high', note: note.path, ...item }, note)
    if (problems.length > 20) onProblem({ severity: 'high', note: note.path, code: 'more-problems', count: problems.length - 20 }, note)
  }
  return { checked, bytes, busy, last, done: true }
}

const historyOf = (picture, note) => {
  let unread = null
  for (const at of new Set([note.path, logicalOf(picture, note)])) {
    const folder = rootOf(picture.root).at(`.fanotes/history/${createHash('sha1').update(at).digest('hex')}`)
    const { value, error } = readJson(folder.at('index.json'), 8 * 1024 * 1024)
    if (unknownNow(error)) unread ??= error
    if (value?.format === 'fanotes-history-v1' && Array.isArray(value.snapshots)) return { points: value.snapshots.length, ...sizeOf(folder, picture.late), newest: iso(statOf(folder.at('index.json'))?.mtimeMs ?? 0) }
  }
  return unread ? { points: null, error: unread } : { points: 0 }
}

/** The text of a scanned or printed page the app recognised, kept beside the vault's notes. */
const recognised = (picture, note) => {
  const pages = new Map()
  const name = `${sha256(logicalOf(picture, note)).slice(0, 32)}.json`
  for (const folder of ['page-text', 'pdf-ocr']) {
    const { value, error } = readJson(rootOf(picture.root).at(`.fanotes/${folder}/${name}`), 8 * 1024 * 1024)
    // Not "no text": a copy of the note is only given after this was looked through.
    if (unknownNow(error)) throw unreadable('The recognised text', error)
    for (const item of Array.isArray(value?.pages) ? value.pages : []) if (Number.isSafeInteger(item?.page) && typeof item.text === 'string' && !pages.has(item.page)) pages.set(item.page, item.text)
  }
  return [...pages].sort((left, right) => left[0] - right[0]).map(([number, text]) => `[${number}]\n${text}`).join('\n\n')
}

// ---------------------------------------------------------------- timeline

/** Everything with a time that is not in the journal. */
const otherEvents = (picture, updates) => {
  const out = []
  const add = (at, area, event, more = {}) => { const t = Date.parse(at); if (Number.isFinite(t)) out.push({ t, area, event, ...more }) }
  if (picture) {
    for (const item of picture.sync?.conflicts ?? []) add(item.at, 'conflict', 'copy-made', { note: item.copyPath })
    if (picture.sync?.lastSyncAt) add(picture.sync.lastSyncAt, 'sync', 'last-round')
    for (const run of picture.conversions.runs) { add(run.startedAt, 'convert', 'started', { run: run.run }); add(run.finishedAt, 'convert', 'finished', { run: run.run }); add(run.undoStartedAt, 'convert', 'undo-started', { run: run.run }); add(run.undoneAt, 'convert', 'undone', { run: run.run }) }
    for (const run of picture.conversions.backups) if (run.kind === 'import') { add(run.createdAt, 'import', 'started', { run: run.run, count: run.imported.length }); add(run.finishedAt, 'import', 'finished', { run: run.run }) }
    for (const batch of picture.left.unsaved) add(batch.at, 'save', 'unsaved-kept', { count: batch.items })
    for (const note of picture.notes.values()) out.push({ t: note.mtimeMs, area: 'vault', event: 'file-time', note: note.path, quiet: true })
  }
  if (updates.lastInstall) add(updates.lastInstall.at, 'update', updates.lastInstall.ok === false ? 'install-failed' : 'installed', { version: updates.lastInstall.version })
  for (const run of updates.runs) if (!['recent', 'disabled', 'current', 'up-to-date'].includes(run.result)) add(run.at, 'update', 'background-run', { result: run.result, version: run.latest })
  for (const item of updates.downloadFailures) add(item.at, 'update', 'download-failed', { phase: item.phase, kind: item.kind })
  return out
}

// ---------------------------------------------------------------- the table

const TOOLS = [
  {
    name: 'overview', about: 'What can be asked, from when the data is, what is missing, and where to start.', params: {},
    async run(ctx) {
      const journal = ctx.journal()
      const picture = await ctx.picture({ optional: true })
      const missing = [
        ...(journal.on ? [] : [{ what: 'journal', why: 'switched-off' }]), ...(journal.events.length ? [] : [{ what: 'journal', why: 'empty' }]),
        ...(ctx.config.error ? [{ what: 'settings', why: ctx.config.error }] : ctx.config.missing ? [{ what: 'settings', why: 'missing' }] : []),
        ...(picture ? [] : [{ what: 'vault', why: noVault(ctx.config) }]),
        ...(picture && !picture.sync?.found ? [{ what: 'sync', why: 'never-synced-here' }] : picture?.sync.error ? [{ what: 'sync', why: picture.sync.error }] : []),
        ...(ctx.appListens() ? [] : [{ what: 'live-state', why: 'app-not-running' }]),
      ]
      return { data: {
        app: ctx.starts().at(-1) ? { version: ctx.starts().at(-1).version, lastStart: iso(ctx.starts().at(-1).t), starts: ctx.starts().length } : null,
        journal: { ...journalState(journal), lostLines: lostLines(journal.events) }, vault: picture ? { notes: picture.notes.size, files: picture.files.size, truncated: picture.truncated } : null, missing,
        firstSteps: [{ tool: 'audit' }, { tool: 'errors' }, { tool: 'timeline', args: { since: '2h' } }],
        tools: TOOLS.map((tool) => ({ tool: tool.name, about: tool.about, options: Object.keys(tool.params) })),
      } }
    },
  },
  {
    name: 'audit', slow: true, about: 'Where to start: everything that looks wrong, the worst first, each with evidence and the next call.',
    params: { depth: { type: 'enum', values: ['quick', 'full'], default: 'quick', about: 'quick: lists, records and first bytes. full: also the text of the notes and every byte, as far as the time goes.' }, areas: { type: 'list', values: ['errors', 'performance', 'updates', 'sync', 'vault', 'journal'], about: 'Only these areas.' }, since: SINCE('7d'), names: NAMES },
    async run(ctx) {
      const { args } = ctx
      const wanted = (area) => !args.areas?.length || args.areas.includes(area)
      const [from, to] = ctx.range(args)
      const journal = ctx.journal()
      const findings = []
      const fine = []
      const notChecked = []
      const report = (area, list) => { if (list.length) findings.push(...list.map((item) => ({ area, ...item }))); else fine.push(area) }
      if (wanted('journal')) {
        const lost = lostLines(journal.events)
        report('journal', [...(journal.on ? [] : [{ severity: 'medium', id: 'journal-off' }]), ...(lost ? [{ severity: 'low', id: 'journal-lines-lost', count: lost, next: { tool: 'log_search', args: { areas: ['audit'] } } }] : [])])
      }
      if (wanted('errors')) {
        const events = journal.events.filter((item) => item.t >= from && item.t <= to)
        const groups = errorGroups(ctx, events)
        if (!events.length) notChecked.push({ area: 'errors', why: 'journal-empty' })
        else report('errors', groups.slice(0, 15).map(({ details, userContent, versions, ...group }) => ({
          severity: group.area === 'disk' || ['gone', 'exception'].includes(group.event) ? 'high' : group.level === 'error' ? 'medium' : 'low', id: `${group.area}-${group.event}`, count: group.count, last: group.last, evidence: [{ ...(group.code ? { code: group.code } : {}), ...(group.notes ? { note: group.notes[0] } : {}), ...details, versions, ...(userContent ? { userContent } : {}) }],
          next: { tool: 'errors', args: { since: args.since } },
        })))
      }
      if (wanted('performance')) {
        const slow = ['start', 'open', 'save', 'input'].flatMap((kind) => performanceOf(journal.figures, kind, from, to).filter((row) => row.count >= 5 && row.p95Ms >= (kind === 'start' ? 5000 : 500) && (!row.before || row.p95Ms > row.before.p95Ms)).slice(0, 3)
          .map((row) => ({ severity: row.before?.count >= 5 && row.p95Ms >= 2 * row.before.p95Ms ? 'medium' : 'low', id: `${kind}-slow`, evidence: [row], next: { tool: 'performance', args: { kind } } })))
        const freezes = journal.events.filter((item) => item.e === 'freeze' && item.t >= from && item.t <= to)
        if (!between(journal.figures, from, to).length && !freezes.length) notChecked.push({ area: 'performance', why: 'no-figures' })
        else report('performance', [...slow, ...(freezes.length ? [{ severity: freezes.some((item) => item.ms >= 5000) || freezes.length > 20 ? 'medium' : 'low', id: 'freezes', count: freezes.length, evidence: [{ longestMs: Math.max(...freezes.map((item) => item.ms ?? 0)), during: count(freezes, (item) => own(item.d?.during)) }], next: { tool: 'performance', args: { kind: 'freeze' } } }] : [])])
      }
      if (wanted('updates')) {
        const updates = ctx.updates()
        const next = { tool: 'updates' }
        if (updates.error) notChecked.push({ area: 'updates', why: updates.error })
        else report('updates', [
          ...(updates.failed ? [{ severity: 'medium', id: 'update-failed', evidence: [updates.failed], next }] : []),
          ...(updates.unfinishedAttempt ? [{ severity: 'medium', id: 'update-attempt-without-result', evidence: [updates.unfinishedAttempt], next }] : []),
          ...(updates.background?.failures >= 3 ? [{ severity: 'low', id: 'update-search-fails', count: updates.background.failures, next }] : []),
        ])
      }
      const picture = await ctx.picture({ optional: true })
      if (!picture) { if (wanted('vault') || wanted('sync')) notChecked.push({ area: 'vault', why: noVault(ctx.config) }) } else {
        if (wanted('sync')) {
          const sync = syncSummary(ctx, picture)
          if (!sync.synced) notChecked.push({ area: 'sync', why: 'never-synced-here' })
          else if (passing(sync.error)) notChecked.push({ area: 'sync', why: sync.error })
          else {
            const next = { tool: 'sync_status' }
            const days = sync.lastSyncAt ? Math.floor((ctx.now - Date.parse(sync.lastSyncAt)) / DAY) : null
            report('sync', [
              ...(sync.error ? [{ severity: 'high', id: 'sync-record-unreadable', evidence: [{ code: sync.error }] }] : []), ...(sync.signedOut ? [{ severity: 'info', id: 'signed-out', next }] : []), ...(sync.otherVault ? [{ severity: 'medium', id: 'account-holds-another-vault', next }] : []),
              ...(sync.on && !sync.signedOut && days > 3 ? [{ severity: 'medium', id: 'no-sync-for-days', evidence: [{ days, lastSyncAt: sync.lastSyncAt }], next }] : []),
              ...(sync.held ? [{ severity: 'low', id: 'notes-held-back', count: sync.held, next: { tool: 'sync_files', args: { state: 'held' } } }] : []), ...(sync.waitingFromServer > sync.held ? [{ severity: 'low', id: 'entries-waiting', count: sync.waitingFromServer - sync.held, next }] : []),
              ...(sync.unfinishedUploads ? [{ severity: 'low', id: 'uploads-unfinished', count: sync.unfinishedUploads, next: { tool: 'sync_files', args: { state: 'uploading' } } }] : []),
            ])
          }
        }
        if (wanted('vault')) {
          const ids = Object.keys(CHECKS).filter((id) => id !== 'orphans' && (args.depth === 'full' || CHECKS[id].needs !== 'texts'))
          const { done, missed } = await runChecks(ctx, picture, ids)
          notChecked.push(...missed.map(({ check, why }) => ({ area: `vault: ${check}`, why })))
          if (args.depth === 'quick') notChecked.push(...Object.keys(CHECKS).filter((id) => CHECKS[id].needs === 'texts').map((id) => ({ area: `vault: ${id}`, why: 'depth-quick' })))
          for (const { check, found, complete } of done) {
            // Nothing found is fine only where everything was looked at.
            if (!found.length && missed.some((item) => item.check === check)) continue
            if (!found.length && !complete) { notChecked.push({ area: `vault: ${check}`, why: 'no-time' }); continue }
            report(`vault: ${check}`, found.length ? [{ severity: found[0].severity, id: check, count: found.length, codes: count(found, (item) => item.code), evidence: found.slice(0, 3).map((item) => findingOf(ctx.names, item)), next: { tool: 'vault_audit', args: { checks: [check] } } }] : [])
          }
          if (args.depth === 'full') {
            const broken = []
            const result = await integrity(ctx, picture.notes.values(), (item) => broken.push(item))
            const partly = picture.unseen || result.busy > 0
            if (partly) notChecked.push({ area: 'vault: integrity', why: 'part-not-seen' })
            if (broken.length || (result.done && !partly)) report('vault: integrity', broken.length ? [{ severity: broken.some((item) => item.severity === 'high') ? 'high' : 'low', id: 'integrity', count: broken.length, codes: count(broken, (item) => item.code), evidence: broken.slice(0, 5).map((item) => findingOf(ctx.names, item)), next: { tool: 'check_integrity' } }] : [])
            if (!result.done) notChecked.push({ area: 'vault: integrity', why: 'no-time', checked: result.checked, of: picture.notes.size, next: { tool: 'check_integrity', args: { cursor: result.last ? ctx.names.path(result.last.path) : undefined } } })
          } else notChecked.push({ area: 'vault: integrity', why: 'depth-quick', next: { tool: 'check_integrity' } })
        }
      }
      findings.sort((left, right) => RANK[left.severity] - RANK[right.severity])
      return { complete: !notChecked.some((item) => item.why === 'no-time') && (!picture || whole(picture)), rows: 'findings', data: { range: { from: iso(from), to: iso(to), journal: journalState(journal) }, app: ctx.starts().at(-1)?.version ?? null, worst: count(findings, (item) => item.severity), findings, ok: fine, notChecked } }
    },
  },
  {
    name: 'log_search', about: 'Entries of the journal on this device.',
    params: { since: SINCE(), until: UNTIL, ...FILTERS, event: { type: 'string', max: 80, pattern: /^[a-z0-9.-]+$/u, hint: 'an event such as save.failed or failed', about: 'Only this event, as area.event or event.' }, text: { type: 'string', max: 100, about: 'Only entries whose details hold this text.' }, start: { type: 'string', max: 8, pattern: /^[0-9a-f]{8}$/u, hint: 'the start of an entry', about: 'Only entries of this start of the app.' }, order: { type: 'enum', values: ['newest', 'oldest'], default: 'newest', about: 'Which come first.' }, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const { args } = ctx
      const [from, to] = ctx.range(args)
      await ctx.known()
      const fits = filterOf(ctx, args)
      const text = args.text?.toLowerCase()
      // Looked for once more in what may go out: a secret is not found by asking for it.
      const holds = (value) => JSON.stringify(value).toLowerCase().includes(text)
      const all = ctx.journal().events.filter((item) => item.t >= from && item.t <= to && (!args.start || item.s === args.start) && (!args.event || args.event === item.e || args.event === `${item.a}.${item.e}`) && fits(item) && (!text || holds([item.c, item.d]) && holds(ctx.redactor.value([item.c, item.d]))))
      return placed(all, args, 'entries', (item) => rowOf(ctx.names, item))
    },
  },
  {
    name: 'timeline', about: 'One order of everything with a time: journal, conflicts, conversions, imports, updates, unsaved work, and with a note also its file times.',
    params: { since: SINCE('1d'), until: UNTIL, ...FILTERS, group: { type: 'enum', values: ['none', 'start', 'day'], default: 'none', about: 'Counts per start of the app or per day instead of entries.' }, order: { type: 'enum', values: ['newest', 'oldest'], default: 'newest', about: 'Which come first.' }, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const { args, names } = ctx
      const [from, to] = ctx.range(args)
      const picture = await ctx.picture({ optional: true })
      const id = args.note === undefined ? null : ctx.idOf(args.note)
      const fits = filterOf(ctx, args)
      const unread = [['settings', ctx.config.error], ['sync', picture?.sync.error], ['conversions', picture?.conversions.error], ['updates', ctx.updates().error]].flatMap(([check, why]) => (passing(why) ? [{ check, why }] : []))
      const rest = unread.length ? { notChecked: unread } : {}
      const extra = args.level ? [] : otherEvents(picture, ctx.updates()).filter((item) => (id === null ? !item.quiet : item.note && names.path(item.note) === id) && (!args.areas?.length || args.areas.includes(item.area)))
      const all = [...ctx.journal().events.filter(fits), ...extra.map(({ t, quiet, ...item }, index) => ({ t: Math.round(t), s: 'disk', q: index, other: item }))].filter((item) => item.t >= from && item.t <= to)
        .sort((left, right) => compare(orderOf(left), orderOf(right)))
      if (args.group !== 'none') {
        const groups = new Map()
        for (const item of all) {
          const key = args.group === 'start' ? item.s : new Date(item.t).toLocaleDateString('sv')
          if (!groups.has(key)) groups.set(key, { [args.group]: key, from: iso(item.t), to: '', events: {}, errors: 0 })
          const group = groups.get(key)
          const event = item.other ? `${item.other.area}.${item.other.event}` : `${item.a}.${own(item.e)}`
          group.to = iso(item.t)
          group.events[event] = (group.events[event] ?? 0) + 1
          if (item.l === 'error') group.errors += 1
        }
        return page([...groups.values()].reverse(), args.cursor ? args : { limit: args.limit }, 'groups', rest)
      }
      return placed(all, args, 'entries', (item) => (item.other ? { at: iso(item.t), source: 'files', ...item.other, ...(item.other.note ? { note: names.path(item.other.note) } : {}) } : rowOf(names, item)), rest)
    },
  },
  {
    name: 'errors', about: 'Errors, crashes and failures in groups, with place in the program, first and last time, and versions.',
    params: { since: SINCE('30d'), until: UNTIL, areas: FILTERS.areas, limit: LIMIT(50), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const [from, to] = ctx.range(ctx.args)
      await ctx.known()
      const { areas } = ctx.args
      return page(errorGroups(ctx, ctx.journal().events.filter((item) => item.t >= from && item.t <= to && (!areas?.length || areas.includes(item.a)))), ctx.args, 'groups')
    },
  },
  {
    name: 'stats', about: `Counts and times per hour, day or week. metric: ${Object.keys(GROUPS).join(', ')}, or one series; without it, the list of all series.`,
    params: { metric: { type: 'string', max: 100, pattern: /^[a-z0-9.-]+$/u, hint: 'a metric or a series name', about: 'A metric or a series.' }, bucket: { type: 'enum', values: ['hour', 'day', 'week'], default: 'day', about: 'Length of a step.' }, since: SINCE('30d'), until: UNTIL, limit: LIMIT(400, 1000), cursor: CURSOR },
    async run(ctx) {
      const { args } = ctx
      const [from, to] = ctx.range(args)
      const figures = between(ctx.journal().figures, from, to)
      if (!args.metric) return page(seriesList(figures), args, 'series', { metrics: Object.keys(GROUPS) })
      const rows = series(figures, args.metric, args.bucket)
      if (!rows.length && !Object.hasOwn(GROUPS, args.metric) && !seriesList(ctx.journal().figures).some((item) => item.name === args.metric)) throw new AuditError('not-found', 'No such metric.', 'stats without metric lists them')
      const of = (start, end) => series(between(ctx.journal().figures, start, end), args.metric, 'hour').reduce((sum, row) => sum + (row.count ?? 0), 0)
      return page(rows, args, 'steps', { metric: args.metric, bucket: args.bucket, last7Days: of(ctx.now - 7 * DAY, ctx.now), the7DaysBefore: of(ctx.now - 14 * DAY, ctx.now - 7 * DAY - 1) })
    },
  },
  {
    name: 'performance', about: 'How long things take: median, 95th percentile, longest, the slowest single cases, and the same span of time before for comparison.',
    params: { kind: { type: 'enum', values: [...Object.keys(KINDS), 'memory'], default: 'save', about: 'What.' }, since: SINCE('7d'), until: UNTIL, limit: LIMIT(40, 200), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const { args } = ctx
      const [from, to] = ctx.range(args)
      const { figures, events } = ctx.journal()
      if (args.kind === 'memory') return page(['main', 'window', 'gpu', 'helpers'].flatMap((name) => { const rows = series(between(figures, from, to), `memory.${name}`, 'week'); return rows.length ? [{ name, lastMb: rows.at(-1).last, maxMb: Math.max(...rows.map((row) => row.max)) }] : [] }), args, 'series', { kind: 'memory' })
      await ctx.known()
      const slowest = events.filter((item) => item.ms !== undefined && item.t >= from && item.t <= to && ({ start: item.e === 'start-phase', freeze: item.e === 'freeze', ipc: item.e === 'slow', input: false })[args.kind] !== false && (['start', 'freeze', 'ipc'].includes(args.kind) ? { start: item.e === 'start-phase', freeze: item.e === 'freeze', ipc: item.a !== 'app' && item.e !== 'freeze' }[args.kind] : item.a === args.kind))
        .sort((left, right) => right.ms - left.ms).slice(0, 10).map((item) => rowOf(ctx.names, item))
      return page(performanceOf(figures, args.kind, from, to), args, 'series', { kind: args.kind, slowest })
    },
  },
  {
    name: 'vault_overview', slow: true, about: 'The vault in numbers: notes by kind and form, sizes, folders, the largest and the newest notes.', params: { names: NAMES },
    async run(ctx) {
      const picture = await ctx.picture()
      const notes = [...picture.notes.values()]
      const folders = new Map()
      for (const note of notes) { const at = note.path.includes('/') ? note.path.split('/')[0] : ''; const row = folders.get(at) ?? { notes: 0, bytes: 0 }; row.notes += 1; row.bytes += note.size; folders.set(at, row) }
      const inner = (name) => sizeOf(rootOf(picture.root).at(`.fanotes/${name}`), picture.late)
      const ages = [['last7Days', 7], ['last30Days', 30], ['last365Days', 365]].map(([name, days]) => [name, notes.filter((note) => ctx.now - note.mtimeMs < days * DAY).length])
      const answer = {
        notes: notes.length, files: picture.files.size, folders: picture.folders, bytes: [...picture.files.values()].reduce((sum, file) => sum + file.size, 0), kinds: count(notes, (note) => kindWord(picture, note)), forms: count(notes, (note) => note.form), shared: notes.filter((note) => note.shared).length, changed: Object.fromEntries(ages),
        topFolders: [...folders].sort((left, right) => right[1].notes - left[1].notes).slice(0, 40).map(([at, row]) => ({ folder: at ? ctx.names.other(at) : '/', ...row })),
        largest: [...notes].sort((left, right) => right.size - left.size).slice(0, 10).map((note) => noteRow(ctx, picture, note)), newest: [...notes].sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, 10).map((note) => noteRow(ctx, picture, note)),
        internal: Object.fromEntries(['history', 'legacy-backup', 'worksheets', 'assets', 'pdf-side', 'trash', 'page-text', 'pdf-ocr'].map((name) => [name, inner(name)])),
        linkedFolders: picture.linked.length, offlineFolders: picture.offline.length, symbolicLinksSkipped: picture.links, unreadableFolders: picture.unreadable.length, ...(picture.tooDeep.length ? { foldersTooDeep: picture.tooDeep.length } : {}),
      }
      return { complete: whole(picture), data: { ...answer, ...unseen(picture), ...cutShort(picture) } }
    },
  },
  {
    name: 'vault_audit', slow: true, about: `Checks of the vault. ${Object.entries(CHECKS).map(([id, check]) => `${id}: ${check.about}`).join(' ')}`,
    params: { checks: { type: 'list', values: Object.keys(CHECKS), about: 'Which; all of them without it.' }, folder: FOLDER, limit: LIMIT(20), cursor: { ...CURSOR, about: 'With exactly one check: go on where the last answer ended.' }, names: NAMES },
    async run(ctx) {
      const { args } = ctx
      const picture = await ctx.picture({ fresh: true })
      const ids = args.checks?.length ? args.checks : Object.keys(CHECKS)
      if (args.cursor && ids.length !== 1) throw new AuditError('bad-request', 'cursor needs exactly one check.')
      // The cheap ones first, so that a short time still answers them.
      const order = ['names', 'heads', 'texts']
      const { done, missed } = await runChecks(ctx, picture, [...ids].sort((left, right) => order.indexOf(CHECKS[left].needs) - order.indexOf(CHECKS[right].needs)), args.folder === undefined ? null : ctx.folderOf(picture, args.folder))
      const complete = !missed.some((item) => item.why === 'no-time') && done.every((item) => item.complete)
      const rest = { checked: { notes: picture.notes.size, files: picture.files.size }, checks: done.map(checkRow), ...(missed.length || ids.includes('damaged') ? { notChecked: [...missed, ...(ids.includes('damaged') ? [{ check: 'damaged', why: 'only-first-bytes', next: { tool: 'check_integrity' } }] : [])] } : {}), ...cutShort(picture) }
      if (done.length === 1) return { complete, ...page(done[0].found.map((item) => ({ check: done[0].check, ...findingOf(ctx.names, item) })), args, 'findings', rest) }
      const findings = done.flatMap(({ check, found }) => found.slice(0, args.limit).map((item) => ({ check, ...findingOf(ctx.names, item) }))).sort((left, right) => RANK[left.severity] - RANK[right.severity])
      const more = done.filter((item) => item.found.length > args.limit).map((item) => ({ tool: 'vault_audit', args: { checks: [item.check], cursor: `o${args.limit}` } }))
      return { complete, rows: 'findings', data: { ...rest, ...(more.length ? { more } : {}), findings } }
    },
  },
  {
    name: 'check_integrity', slow: true, about: 'Reads notes completely: structure, checksums of every entry, the hashes an archive lists, its content hash, the end of its PDF (pdf-more-after-end: it opens, and the importer leaves it as it is). Of a PDF in the old format the beginning and the end. Goes on with cursor when the time is over.',
    params: { folder: FOLDER, note: NOTE(false), cursor: CURSOR, limit: LIMIT(200), names: NAMES },
    async run(ctx) {
      const { args, names } = ctx
      const picture = await ctx.picture({ fresh: args.cursor === undefined })
      const inside = inFolder(args.folder === undefined ? null : ctx.folderOf(picture, args.folder))
      const all = args.note === undefined ? [...picture.notes.values()].filter((note) => inside(note.path)).sort((left, right) => (left.path < right.path ? -1 : 1)) : [ctx.noteOf(picture, args.note)]
      let from = 0
      if (args.cursor !== undefined) { from = all.findIndex((note) => names.path(note.path) === args.cursor) + 1; if (!from) throw new AuditError('not-found', 'cursor: this note is not there any more. Start again without it.') }
      const problems = []
      const owners = []
      let full = null
      const list = function* () { for (const note of all.slice(from)) { if (problems.length >= args.limit) { full = true; return } yield note } }
      const result = await integrity(ctx, list(), (item, note) => { problems.push(findingOf(names, item)); owners.push(names.path(note.path)) })
      // Cut inside a note, the next answer starts with that note again.
      const cursors = owners.map((id, index) => (owners[index + 1] === id ? owners.slice(0, index).findLast((other) => other !== id) ?? null : id))
      const more = !result.done || full
      return { complete: !more && !picture.truncated, rows: 'problems', cursors, next: more && result.last ? names.path(result.last.path) : null, data: { notes: all.length, before: from, checked: result.checked, bytes: result.bytes, ...(result.busy ? { changingOrInUse: result.busy } : {}), ...unseen(picture), codes: count(problems, (item) => item.code), problems } }
    },
  },
  {
    name: 'vault_list', slow: true, about: 'Notes with kind, size and time.',
    params: { folder: FOLDER, kind: { type: 'enum', values: ['markdown', 'famd', 'pdf', 'story', 'unknown'], about: 'Only this kind.' }, form: { type: 'enum', values: ['archive', 'loose'], about: 'Only .fanote archives, or only old-format files.' }, changedSince: SINCE(), sort: { type: 'enum', values: ['newest', 'oldest', 'largest', 'path'], default: 'newest', about: 'Order.' }, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const { args } = ctx
      const picture = await ctx.picture()
      const inside = inFolder(args.folder === undefined ? null : ctx.folderOf(picture, args.folder))
      const from = args.changedSince === undefined ? -Infinity : ctx.timeOf(args.changedSince)
      const sorted = { newest: (a, b) => b.mtimeMs - a.mtimeMs, oldest: (a, b) => a.mtimeMs - b.mtimeMs, largest: (a, b) => b.size - a.size, path: (a, b) => (a.path < b.path ? -1 : 1) }[args.sort]
      const all = [...picture.notes.values()].filter((note) => inside(note.path) && note.mtimeMs >= from && (!args.form || note.form === args.form) && (!args.kind || kindWord(picture, note) === args.kind)).sort((a, b) => sorted(a, b) || (a.path < b.path ? -1 : 1))
      const found = page(all, args, 'notes')
      found.data = { ...found.data, ...unseen(picture), notes: found.data.notes.map((note) => noteRow(ctx, picture, note)) }
      return { complete: whole(picture), ...found }
    },
  },
  {
    name: 'vault_search', slow: true, about: 'Notes whose name or text holds these words. Gives names and pieces of text, so it needs names.',
    params: { query: { type: 'string', required: true, max: 200, about: 'The words, as they stand in the note.' }, folder: FOLDER, limit: LIMIT(20, 100), cursor: CURSOR, names: { ...NAMES, about: 'Has to be true: the answer is names and text.' } },
    async run(ctx) {
      const { args, names, redactor } = ctx
      if (args.names !== true) throw new AuditError('refused', 'vault_search answers with names and text. Call it with names: true if that is wanted.')
      const picture = await ctx.picture()
      const inside = inFolder(args.folder === undefined ? null : ctx.folderOf(picture, args.folder))
      const all = [...picture.notes.values()].filter((note) => inside(note.path)).sort((a, b) => (a.path < b.path ? -1 : 1))
      const query = args.query.normalize('NFC').toLowerCase()
      const from = args.cursor === undefined ? 0 : all.findIndex((note) => names.path(note.path) === args.cursor) + 1
      const matches = []
      const cursors = []
      let last = null
      let cut = 0
      let unread = 0
      for (const note of all.slice(from)) {
        if ((last && ctx.late()) || matches.length >= args.limit) break
        last = note
        const { text = '', boxes = [], error } = await picture.contents.words(note)
        if (error) unread += 1
        const content = [note.path, text, ...boxes].join('\n').normalize('NFC')
        // Counted whether the words are there or not: what is cleaned ends there, and the answer must not say what is behind.
        if (content.length > SEARCHED) cut += 1
        if (!content.toLowerCase().includes(query)) continue
        // Looked for once more in what may go out: a secret is not found by asking for it.
        const clean = redactor.text(content, SEARCHED)
        const at = clean.toLowerCase().indexOf(query)
        if (at < 0) continue
        matches.push({ note: names.path(note.path), userContent: { excerpt: clean.slice(Math.max(0, at - 100), at + query.length + 160) } })
        cursors.push(names.path(note.path))
      }
      const more = Boolean(last) && last !== all.at(-1)
      return { complete: !more && !cut && !unread && !picture.truncated, rows: 'matches', cursors, next: more ? names.path(last.path) : null, data: { ...(cut ? { searchedToCharacter: SEARCHED, longerNotes: cut } : {}), ...(unread ? { notRead: unread } : {}), ...unseen(picture), matches } }
    },
  },
  {
    name: 'note_info', about: 'Everything about one note but its text: parts, hashes, preview, links, old names, versions, sync, and its last events.', params: { note: NOTE(true), names: NAMES },
    async run(ctx) {
      const { args, names } = ctx
      const picture = await ctx.picture()
      const note = ctx.noteOf(picture, args.note)
      const { contents, sync } = picture
      const head = note.form === 'archive' ? contents.head(note.file) : null
      const facts = await contents.facts(note)
      const files = note.parts ?? [note.file, ...(note.companion ? [note.companion] : [])]
      const id = names.path(note.path)
      const events = ctx.journal().events.filter((item) => about(names, item, id))
      const base = files.map((file) => ({ file, known: sync?.files?.get(file.path) })).filter((item) => item.known)
      const near = (picture.families.get(note.family) ?? []).filter((item) => item !== note)
      const same = picture.conversions.aliases.entries.filter((item) => item.to === note.path).map((item) => names.old(item.from))
      const records = [...picture.conversions.items.filter((item) => item.to === note.path || item.undoneAs === note.path).map((item) => ({ from: names.old(item.from), state: item.state, by: item.byImport ? 'import' : 'conversion', run: item.run })), ...picture.conversions.backups.flatMap((run) => run.imported.filter((item) => item.to === note.path).map((item) => ({ from: names.old(item.from), state: item.companion ? 'handwriting-added' : 'imported', by: 'import', run: run.run })))].slice(0, 20)
      return { data: {
        ...noteRow(ctx, picture, note),
        ...(head ? { archive: head.error ? { error: head.error } : {
          title: names.other(typeof head.title === 'string' ? head.title : ''), created: time(head.created), modified: time(head.modified), writtenBy: { app: head.generator?.app === 'FaNotes' ? 'FaNotes' : names.other(String(head.generator?.app ?? '')), version: version(head.generator?.version) ?? names.other(String(head.generator?.version ?? '')), platform: ['linux', 'win32', 'darwin', 'android', 'web'].includes(head.generator?.platform) ? head.generator.platform : names.other(String(head.generator?.platform ?? '')) }, contentHash: head.contentHash, needsNewerApp: head.newer, preview: !head.entries['preview.pdf'] ? 'missing' : head.previewSource === PLACEHOLDER_PREVIEW_SOURCE ? 'stand-in' : head.previewSource === head.contentHash ? 'current' : 'old',
          entries: Object.entries(head.entries).slice(0, 100).map(([entry, item]) => ({ entry: entryName(names, entry), bytes: item.size, sha256: item.sha256 })),
        } } : { files: files.slice(0, 100).map((file) => ({ file: names.path(file.path), bytes: file.size, modified: iso(file.mtimeMs) })) }),
        text: facts.error ? { error: facts.error } : { characters: facts.length, links: facts.links.filter((item) => !item.image).length, pictures: facts.links.filter((item) => item.image).length, worksheets: facts.worksheets.length },
        ...(near.length ? { sameName: near.slice(0, 20).map((item) => names.path(item.path)) } : {}), ...(same.length ? { oldNames: same.slice(0, 50) } : {}), ...(records.length ? { conversion: records } : {}), history: historyOf(picture, note),
        sync: sync?.error ? { error: sync.error } : !sync?.files ? null : base.length ? base.slice(0, 20).map(({ file, known }) => ({ file: names.path(file.path), revision: known.revision, sameAsLastSync: known.size === file.size && Math.abs((known.mtimeMs ?? 0) - file.mtimeMs) <= 1 })) : 'unknown-to-sync',
        events: { total: events.length, last: events.slice(-10).reverse().map((item) => rowOf(names, item)) },
        next: [{ tool: 'check_integrity', args: { note: id } }, { tool: 'timeline', args: { note: id, since: '30d' } }],
      }, complete: whole(picture) }
    },
  },
  {
    name: 'note_content', about: 'What stands in one note, as data under userContent.',
    params: { note: NOTE(true), part: { type: 'enum', values: ['text', 'boxes', 'recognised'], default: 'text', about: 'The typed text, the text boxes, or the text recognised on PDF pages.' }, maxChars: { type: 'integer', min: 1, max: 40_000, default: 20_000, about: 'Characters at most.' }, cursor: CURSOR },
    async run(ctx) {
      const { args, names, redactor } = ctx
      const picture = await ctx.picture()
      const note = ctx.noteOf(picture, args.note)
      const from = args.cursor === undefined ? 0 : Number(/^o(\d{1,7})$/u.exec(args.cursor)?.[1] ?? NaN)
      if (Number.isNaN(from)) throw new AuditError('bad-request', 'cursor: not from this tool')
      let raw = ''
      if (args.part === 'recognised') raw = recognised(picture, note)
      else {
        const { text, boxes, error } = await picture.contents.words(note)
        if (error) throw new AuditError('failed', `The note cannot be read (${error}).`)
        raw = args.part === 'boxes' ? boxes.join('\n\n') : text
      }
      // Cleaned as a whole and cut afterwards: a cut could go through a secret.
      const clean = redactor.text(raw)
      let end = Math.min(clean.length, from + args.maxChars)
      // Quotes and line ends take more room in the answer than in the text.
      while (end > from + 1 && JSON.stringify(clean.slice(from, end)).length > 55_000) end = from + Math.floor((end - from) * 0.8)
      return { complete: end >= clean.length, next: end < clean.length ? `o${end}` : null, data: { note: names.path(note.path), part: args.part, characters: clean.length, from, ...(raw.length > SEARCHED ? { onlyTheFirst: SEARCHED } : {}), userContent: { text: clean.slice(from, end) } } }
    },
  },
  { name: 'sync_status', slow: true, about: 'The sync of this vault as it stands in the files: account (pseudonym), last round, what waits.', params: {}, async run(ctx) { const picture = await ctx.picture(); return { data: syncSummary(ctx, picture), complete: whole(picture) } } },
  {
    name: 'sync_files', slow: true, about: 'File by file: what is on the disk against what the sync knew at its last round.',
    params: { state: { type: 'enum', values: NOTE_STATES, about: 'Only this state.' }, folder: FOLDER, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const { args, names } = ctx
      const picture = await ctx.picture()
      needSync(picture)
      const inside = inFolder(args.folder === undefined ? null : ctx.folderOf(picture, args.folder))
      const rows = syncRows(ctx, picture).filter((row) => inside(row.file))
      const found = page(rows.filter((row) => (args.state ? row.state === args.state : row.state !== 'synced')), args, 'files', { states: count(rows, (row) => row.state) })
      found.data.files = found.data.files.map((row) => ({ ...row, file: names.path(row.file) }))
      return { complete: whole(picture), ...found }
    },
  },
  {
    name: 'conflicts', slow: true, about: 'Versions kept beside a note: from when, whether the note is still there, and the sizes of both.', params: { limit: LIMIT(100), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const picture = await ctx.picture()
      const { found } = await runCheck('conflict-copies', picture)
      const size = (at) => picture.notes.get(at)?.size ?? null
      const recorded = (picture.sync?.conflicts ?? []).filter((item) => !picture.files.has(item.copyPath)).length
      return { complete: whole(picture), ...page(found.sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : -1)).map(({ severity, ...item }) => ({ ...findingOf(ctx.names, item), bytes: size(item.note), ...(item.of ? { bytesOfNote: size(item.of) } : {}) })), ctx.args, 'conflicts', picture.sync?.error ? { recordError: picture.sync.error, recordedButGone: null } : { recordedButGone: recorded }) }
    },
  },
  {
    name: 'conversions', about: 'Conversions to .fanote, their undo, and imports of old files: runs, notes that are open or failed, backups, the list of old names.',
    params: { state: { type: 'enum', values: ['open', 'failed', 'planned', 'written', 'verified', 'removed', 'reverted', 'superseded', 'excluded', 'other'], about: 'Only notes in this state; without it the open and failed ones.' }, run: { type: 'string', max: 32, pattern: /^[0-9a-f]{32}$/u, hint: 'the id of a run', about: 'Only this run.' }, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
    async run(ctx) {
      const { args, names, redactor } = ctx
      const { conversions: found } = await ctx.picture()
      const items = found.items.filter((item) => (!args.run || item.run === args.run) && (args.state === 'open' || !args.state ? item.open || (!args.state && item.state === 'failed') : item.state === args.state))
      const rows = items.map((item) => ({ from: names.old(item.from), ...(item.to ? { to: names.path(item.to) } : {}), kind: item.kind, state: item.state, run: item.run, attempts: item.attempts, ...(item.error ? { error: errorWord(item.error), ...(args.names === true ? { userContent: { error: redactor.text(item.error, 400) } } : {}) } : {}), ...(item.undoneAs ? { undoneAs: names.path(item.undoneAs) } : {}) }))
      return page(rows, args, 'notes', {
        ...(found.error ? { recordError: found.error } : {}), runs: found.runs.slice(-50).map(({ touchedAt, ...run }) => run), states: count(found.items, (item) => item.state),
        ...(found.otherBackups ? { otherFolders: found.otherBackups } : {}),
        backups: found.backups.slice(-100).map(({ imported, touchedAt, ...run }) => ({ ...run, ...(run.kind === 'import' ? { imported: imported.length, conflicts: imported.filter((item) => item.conflict).length, duplicates: imported.filter((item) => item.adopted).length } : {}) })), oldNames: { count: found.aliases.entries.length, ...(found.aliases.error ? { error: found.aliases.error } : {}) },
      })
    },
  },
  { name: 'updates', about: 'Versions, the last installation, failures, and the runs of the background search.', params: { since: SINCE('30d') }, async run(ctx) { const [from] = ctx.range(ctx.args); const { runs, downloadFailures, ...rest } = ctx.updates(); const recent = (list) => list.filter((item) => Date.parse(item.at) >= from); return { data: { ...rest, versionsUsed: ctx.versions(), backgroundRuns: { total: recent(runs).length, results: count(recent(runs), (item) => item.result ?? item.kind), last: recent(runs).slice(-20).reverse() }, downloadFailures: recent(downloadFailures).slice(-20).reverse() } } } },
  {
    name: 'settings', about: 'All settings of the app. Secrets: only whether one is set. What the user typed: only with names.', params: { names: NAMES },
    async run(ctx) {
      if (ctx.config.error) throw unreadable('The settings', ctx.config.error, true)
      const changed = new Map(ctx.journal().events.filter((item) => item.a === 'settings' && item.e === 'changed' && typeof item.d?.key === 'string').map((item) => [item.d.key, iso(item.t)]))
      const { settings, unclassified } = describeSettings(ctx.config.settings, { redactor: ctx.redactor, names: ctx.args.names === true })
      const typed = {}
      // A row and not a key per setting: below a key such as openAiApiKey the redactor blanks everything.
      const rows = Object.entries(settings).map(([setting, { value, ...item }]) => {
        const shown = value && typeof value === 'object' ? JSON.stringify(value) : value
        const typedIn = value !== undefined && (item.class === 'name' || !isPlain(value))
        if (typedIn) typed[setting] = shown
        return { setting, ...item, ...(typedIn || value === undefined ? {} : { value: shown }), ...(changed.has(setting) ? { lastChanged: changed.get(setting) } : {}) }
      })
      return { data: { unclassified, settings: rows, ...(Object.keys(typed).length ? { userContent: { values: Object.entries(typed).map(([setting, value]) => ({ setting, value })) } } : {}) } }
    },
  },
  {
    name: 'environment', about: 'Computer, system, disks, add-ons, size of the parts of the profile.', params: { names: NAMES },
    async run(ctx) {
      const { addons, ...found } = ctx.environment()
      const features = Object.fromEntries(Object.entries(ctx.config.settings).filter(([key, value]) => key.startsWith('experimental') && settingClass(key) === 'plain' && typeof value === 'boolean'))
      return { data: { app: ctx.starts().at(-1)?.version ?? null, ...found, addons: addons.map((name) => ctx.names.other(name)), experiments: features, notAvailable: [{ what: 'graphics, screens, pen', why: 'needs the running app' }] } }
    },
  },
]
const shared = { NAMES, NOTE, TEXT, recognised, LIMIT, CURSOR, SINCE, FILTERS, count, iso, filterOf, rowOf, placeOf, page, isPlain, kindWord, unseen, whole, cutShort }
TOOLS.push(...require('./live-tools.cjs')(shared), ...require('./old-files-tools.cjs')(shared), ...require('./report-tools.cjs')(shared, (name) => byName.get(name)))
const byName = new Map(TOOLS.map((tool) => [tool.name, tool]))

module.exports = { TOOLS, toolOf: (name) => byName.get(name) }
