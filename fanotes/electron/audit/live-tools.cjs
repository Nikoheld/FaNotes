'use strict'

// The tools that ask the running app (live-host.cjs, live-answers.cjs). The part here runs in the process of the tool, like
// every other: it turns names into pseudonyms and puts what a person wrote under `userContent`. `live: true` says that the
// app must run; `lane` that the call does not hold up the tools that read files.

const { AuditError } = require('./core.cjs')
const { isOwn, version } = require('./own-words.cjs')
const { time } = require('./readers/profile.cjs')

const STATUS = ['unavailable', 'signed-out', 'idle', 'syncing', 'offline', 'error', 'paused', 'stopping']
const PHASES = ['pull', 'scan', 'push']
const WORK = ['unsaved', 'hold', 'story']
const PROCESSES = ['main', 'window', 'gpu', 'helper']
const WINDOWS = ['main', 'note', 'book', 'other']
const WHY = ['signed-out', 'sync-off', 'offline', 'server', 'stopped', 'changed']
/** What the comparison with the server says about a file, the worst first. */
const STATES = ['missing-there', 'older-there', 'name-unreadable', 'other-name', 'missing-here', 'deleted-there', 'newer-there', 'held', 'delete-waiting', 'kept-away']

/** Roles of the parts of a window, as ARIA names them. */
const ROLES = [
  'alert', 'alertdialog', 'application', 'article', 'banner', 'button', 'canvas', 'cell', 'checkbox', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'dialog', 'document', 'form', 'frame', 'grid', 'gridcell', 'group', 'heading', 'img', 'link', 'list', 'listbox',
  'listitem', 'log', 'main', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'navigation', 'note', 'note-text', 'option', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'search', 'separator', 'slider', 'spinbutton', 'status', 'switch',
  'tab', 'table', 'tablist', 'tabpanel', 'text', 'textbox', 'toolbar', 'tooltip', 'tree', 'treeitem', 'video',
]
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const word = (list, value) => (list.includes(value) ? value : 'other')
const number = (value) => (Number.isFinite(value) ? value : null)
const list = (value) => (Array.isArray(value) ? value : [])
const text = (value) => (typeof value === 'string' && value ? value : null)
/** Numbers and yes or no, by name; nothing else of what the app sent. */
const plain = (value, names) => Object.fromEntries(names.flatMap((name) => (typeof value?.[name] === 'boolean' || Number.isFinite(value?.[name]) ? [[name, value[name]]] : [])))

/** `shared`: the options, filters and rows of tools.cjs. */
module.exports = ({ NAMES, TEXT, LIMIT, CURSOR, FILTERS, filterOf, rowOf, placeOf, page }) => [
  {
    name: 'live_state', live: true, lane: 'live', about: 'How the running app stands right now: windows, processes, the open note, the sync and what it waits for, and whether the window answers. With names also what the sync says about its errors.', params: { names: NAMES },
    async run(ctx) {
      const said = await ctx.live()
      const { sync } = said
      // A sentence of the sync can hold the name of a note.
      const { names: wanted } = ctx.args
      const failed = list(sync?.failed).map((item) => ({ ...(text(item?.path) ? { file: ctx.names.path(item.path) } : {}), ...(wanted ? { userContent: { reason: text(item?.reason) } } : {}) }))
      return { source: 'app', data: {
        app: { version: version(said.app?.version), startedAt: time(said.app?.startedAt), runningSeconds: number(said.app?.runningSeconds) },
        window: plain(said.window, ['answers', 'hidden', 'focused', 'bar']),
        windows: list(said.windows).map((item) => ({ kind: word(WINDOWS, item?.kind), ...plain(item, ['visible', 'minimized', 'focused', 'fullscreen', 'loading', 'crashed']) })),
        processes: list(said.processes).map((item) => ({ kind: word(PROCESSES, item?.kind), ...plain(item, ['megabytes', 'cpuPercent']) })),
        journal: { ...plain(said.journal, ['on', 'detail']), ...(time(said.journal?.detailUntil) ? { detailUntil: time(said.journal.detailUntil) } : {}) },
        openNote: text(said.openNote) ? { note: ctx.names.path(said.openNote), work: sync?.openWork ? word(WORK, sync.openWork) : null } : null,
        sync: sync ? {
          status: word(STATUS, sync.status), ...plain(sync, ['signedIn', 'vaultSync', 'otherAccountsVault', 'pendingLocal', 'trackedFiles', 'heldRemote', 'openConflicts', 'formatHeld', 'failedCount']), lastSyncAt: time(sync.lastSyncAt),
          ...(Number.isFinite(sync.pausedUntil) ? { pausedUntil: time(new Date(Math.min(8.64e15, Math.max(0, sync.pausedUntil))).toISOString()) } : {}),
          ...(sync.progress ? { progress: { phase: word(PHASES, sync.progress.phase), ...plain(sync.progress, ['done', 'total']) } } : {}),
          error: Boolean(text(sync.error)), ...(wanted && text(sync.error) ? { userContent: { error: sync.error } } : {}), failed,
        } : null,
      } }
    },
  },
  {
    name: 'log_follow', live: true, lane: 'follow', about: 'Waits for new entries of the journal and gives them. Without "after" from now on; then with the "next" of the answer before. On the command line it goes on until it is ended.',
    params: { after: { ...CURSOR, about: 'The "next" of the answer before.' }, wait: { type: 'integer', min: 0, max: 20, default: 15, about: 'Seconds to wait at most.' }, ...FILTERS, limit: LIMIT(200), names: NAMES },
    async run(ctx) {
      const { args } = ctx
      await ctx.known()
      const lastOf = (events) => {
        // By number within the last start: a line can tell of a moment before the one above it.
        const newest = events.reduce((best, item) => (!best || item.t > best.t ? item : best), null)
        return newest && events.reduce((best, item) => (item.s === newest.s && item.q > best.q ? item : best), newest)
      }
      const place = args.after === undefined ? null : /^(\d{1,16})\.([0-9a-f]{8})\.(\d{1,10})$/u.exec(args.after)
      if (args.after !== undefined && !place) throw new AuditError('bad-request', 'after: not from this tool')
      let journal = ctx.journal()
      const first = lastOf(journal.events)
      const from = place ? { t: Number(place[1]), s: place[2], q: Number(place[3]) } : first ?? { t: 0, s: '00000000', q: 0 }
      const isNew = (item) => (item.s === from.s ? item.q > from.q : item.t > from.t)
      const fits = filterOf(ctx, args)
      const found = () => journal.events.filter((item) => isNew(item) && fits(item))
      let rows = found()
      let asked = null
      if (!rows.length) {
        const last = lastOf(journal.events)
        asked = await ctx.live({ start: last?.s ?? '', line: last?.q ?? 0 })
        if (asked.news) { journal = ctx.journalAgain(); rows = found() }
      }
      const part = rows.slice(0, args.limit)
      const end = rows.length > part.length ? part.at(-1) : lastOf(journal.events.filter(isNew)) ?? from
      return { ...(asked ? { source: 'app' } : {}), data: { journal: asked ? asked.on === true : journal.on, entries: part.map((item) => rowOf(ctx.names, item)) }, rows: 'entries', cursors: part.map(placeOf), next: placeOf(end) }
    },
  },
  {
    name: 'log_level', live: true, lane: 'live', changes: true, about: 'More detail in the journal for a while: every call between window and app, with its time. Ends by itself, at the latest with the access.',
    params: { level: { type: 'enum', values: ['debug', 'info'], default: 'debug', about: 'debug: more. info: as usual again.' }, minutes: { type: 'integer', min: 1, max: 30, default: 10, about: 'For how long.' } },
    async run(ctx) {
      const said = await ctx.live()
      return { source: 'app', data: { level: word(['debug', 'info'], said.level), until: time(said.until), next: { tool: 'log_follow', args: { areas: ['ipc'] } } } }
    },
  },
  {
    name: 'check_sync', live: true, lane: 'live', about: 'Compares this device with the list on the server, file by file. It only looks: nothing is transferred or repaired. At most once a minute; until then the last comparison is given again.',
    params: { full: { type: 'boolean', about: 'Also compare the names of all files.' }, state: { type: 'list', values: STATES, about: 'Only these differences.' }, names: NAMES, limit: LIMIT(100), cursor: CURSOR },
    async run(ctx) {
      const { args } = ctx
      const said = await ctx.live()
      if (said.ok !== true) return { source: 'app', complete: false, data: { compared: false, why: word(WHY, said.why), ...(Number.isInteger(said.status) ? { status: said.status } : {}), comparedAt: time(said.comparedAt) } }
      const all = list(said.rows).filter((row) => row && STATES.includes(row.state)).sort((left, right) => STATES.indexOf(left.state) - STATES.indexOf(right.state))
      const states = {}
      for (const row of all) states[row.state] = (states[row.state] ?? 0) + 1
      const rows = (args.state?.length ? all.filter((row) => args.state.includes(row.state)) : all).map((row) => ({
        state: row.state, ...(text(row.path) ? { file: ctx.names.path(row.path) } : {}), ...(text(row.name) ? { nameThere: ctx.names.path(row.name) } : {}),
        ...(number(row.here) !== null ? { revisionHere: row.here } : {}), ...(number(row.there) !== null ? { revisionThere: row.there } : {}), ...(number(row.bytes) !== null ? { bytes: row.bytes } : {}),
        ...(text(row.deviceId) ? { writtenHere: row.deviceId === said.ownDevice } : {}),
      }))
      const answer = page(rows, args, 'differences', {
        compared: true, comparedAt: time(said.comparedAt), full: said.full === true, during: word(STATUS, said.during), wholeList: said.complete === true,
        ...plain(said, ['entries', 'deleted', 'tracked', 'same', 'moved', 'cursor', 'newest']), ...(said.moved > 0 ? { movedFiles: list(said.movedPaths).filter(text).slice(0, 50).map((path) => ctx.names.path(path)) } : {}), states, ...(said.left > 0 ? { leftOut: said.left } : {}),
      })
      return { ...answer, source: 'app', complete: said.complete === true && !said.left && answer.next === null }
    },
  },
  {
    name: 'window_snapshot', live: true, lane: 'live', changes: true, about: 'The main window as it is now. tree: its parts with place and state, and the words of the app itself; with text also names and what is shown of a note outside of its page, of the page only its length. picture: a PNG of it, left as a file in .audit/kept in the profile folder of FaNotes until the access ends; only while nothing but notes is open.',
    params: { mode: { type: 'enum', values: ['tree', 'picture'], default: 'tree', about: 'A list of its parts, or a picture.' }, text: TEXT, limit: LIMIT(300), cursor: CURSOR },
    async run(ctx) {
      const { args } = ctx
      if (args.mode === 'picture') {
        if (!args.text) throw new AuditError('refused', 'A picture shows names and the text of notes.', 'Ask for it with text.')
        const said = await ctx.live()
        const bytes = Buffer.from(text(said.png) ?? '', 'base64')
        if (!bytes.subarray(0, PNG.length).equals(PNG)) throw new AuditError('failed', 'The picture could not be taken.')
        return { source: 'app', data: { kind: 'png', bytes: bytes.length, ...plain(said, ['width', 'height']) }, file: { kind: 'picture', bytes } }
      }
      const said = await ctx.live()
      const parts = list(said.rows).map((row) => ({
        role: word(ROLES, row?.role), box: list(row?.box).slice(0, 4).map(number), ...plain(row, ['depth', 'withheld', 'characters', 'secret', 'filled', 'disabled', 'checked', 'expanded', 'selected', 'pressed', 'focused']), ...(text(row?.words) ? { userContent: { text: row.words } } : {}),
      }))
      const answer = page(parts, args, 'parts', { ...plain(said, ['width', 'height']), ...(said.left > 0 ? { leftOut: said.left } : {}) })
      return { ...answer, source: 'app', complete: !said.left && answer.next === null }
    },
  },
  {
    name: 'performance_trace', live: true, lane: 'live', about: 'Records for some seconds what the main process and the main window spend their time on, and gives the functions that took most. The app is a little slower meanwhile.',
    params: { seconds: { type: 'integer', min: 5, max: 60, default: 10, about: 'How long to record. Over MCP, take less than the client waits.' } },
    async run(ctx) {
      const said = await ctx.live()
      const name = (value) => (typeof value === 'string' && /^[\w$.() #]{1,80}$/u.test(value) ? value : 'other')
      const file = (value) => (typeof value === 'string' && (/^[\w-]{1,80}\.(?:[cm]?js|bundle\.cjs)$/u.test(value) || /^node:[a-z0-9_/]{1,60}$/u.test(value) || ['engine', 'outside', 'node'].includes(value) || isOwn(value)) ? value : 'other')
      const part = (value) => (value ? { ...plain(value, ['ms', 'busyMs', 'busyPercent']), hottest: list(value.hottest).map((row) => ({ function: name(row?.function), file: file(row?.file), ...plain(row, ['line', 'column', 'ms', 'percent']) })) } : null)
      return { source: 'app', data: { ...plain(said, ['seconds']), main: { ...part(said.main), loopDelayMs: plain(said.main?.loopDelayMs, ['p50', 'p99', 'max']) }, window: part(said.window) } }
    },
  },
]
