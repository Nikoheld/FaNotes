// The service log of the website: sync requests, rounds, conflicts, refused uploads and errors. It carries account
// ids, file ids, user names in routes and free text of other modules: an account becomes a pseudonym, a route one of
// the patterns below, everything else a declared word or a count. A line that is not one of the known shapes is only
// counted.
//
// Two kinds of numbers. Faults (errors, refused uploads, conflicts, warnings) are counted over the whole time asked for.
// Use (requests, rounds, accepted uploads, durations) is counted only from finished clock hours in which three or more
// accounts were there: one person's hour, taken out by subtracting two answers, would be their diary. For the same
// reason the rows per account do not follow `hours`: they always cover the same seven days.

import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

import { FLOOR, about, bump, count, hoursOf, oneOf, percentileOf, readonly, rows, say, within } from './frame.mjs'
import { parse } from './read.mjs'

const MAX_LINES = 2_000_000
const MAX_LINE = 20_000
const MAX_DURATIONS = 20_000
const MAX_ACCOUNTS = 5000
const HOUR_MS = 3_600_000
const ACCOUNT_DAYS = 7

const ID = ':id'
const ROUTES = [
  '/limits', '/prelogin', '/register', '/login', '/logout', '/account', '/password', '/changes', '/integrity', '/username', '/email', '/userkey', '/events',
  '/devices/:deviceId', `/files/${ID}`, `/files/${ID}/revisions`, `/files/${ID}/restore`, `/files/${ID}/uploads`, `/files/${ID}/uploads/:uploadId`, `/files/${ID}/uploads/:uploadId/complete`,
  '/formats/fanote', '/formats/fanote/:action',
  '/shares', '/shares/:shareId', '/shares/:shareId/respond', '/shares/:shareId/changes', '/shares/:shareId/live-room', '/shares/:shareId/live-rooms', '/shares/:shareId/live/:channel', `/shares/:shareId/files/${ID}`,
  '/users/:name', '/blocks', '/blocks/:name',
]
const routeWord = oneOf(ROUTES)
/** The routes the server writes hold user names and channel words in a few places: those are cut off here. */
export const routePattern = (value) => routeWord(String(value ?? '').slice(0, 200)
  .replace(/^\/users\/.*$/u, '/users/:name')
  .replace(/^\/blocks\/.*$/u, '/blocks/:name')
  .replace(/^(\/shares\/:shareId\/live)\/.*$/u, '$1/:channel')
  .replace(/^\/formats\/fanote\/.+$/u, '/formats/fanote/:action'))

const method = oneOf(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const reason = oneOf(['quota', 'server-full', 'files', 'guard', 'stale', 'chunk-hash', 'offset', 'incomplete', 'client-header', 'format'])
const failureCode = oneOf(['INTERNAL', 'ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'ENOMEM', 'ENOENT', 'EEXIST', 'EBUSY', 'ENOTDIR', 'EISDIR', 'EXDEV', 'EBADF', 'EAGAIN', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'])
const serviceName = oneOf(['kanti-web', 'commute', 'ai-proxy', 'schulnetz', 'mensa', 'homework', 'share', 'push', 'fcm', 'releases', 'bug-reports', 'diagnostics', 'timetables', 'work-requests', 'site'])
/** Fixed beginnings of the plain warnings the server prints. */
const PLAIN = [
  ['Sync log compaction failed', 'sync-compaction-failed'], ['Sync held row release failed', 'held-release-failed'], ['Sync orphan account directory cleanup failed', 'orphan-cleanup-failed'],
  ['Sync upload sweep failed', 'upload-sweep-failed'], ['Profile sweep failed', 'profile-sweep-failed'],
]
say(...PLAIN.map(([, word]) => word))

// A server fault of the website (public-error.mjs) is a plain line "[<method> <path>] server fault: …" followed by
// the stack. Only the kind of the route is counted; the path and the text stay where they are.
const FAULT = /\[([^\]]{0,300})\] server fault:/u
const FAULT_ROUTES = [
  [/^\/download\/(?:(?:beta|nightly)\/)?(?:install|windows)-guide$/u, 'install-guide'],
  [/^\/download\/(?:(?:beta|nightly)\/)?checksums$/u, 'checksums'],
  [/^\/download\//u, 'package-download'],
  [/^\/api\/release$/u, 'release-info'],
  [/^\/api\/v1\/updates\//u, 'update-check'],
  [/^\/api\/v1\/sync(?:\/|$)/u, 'sync'],
  [/^\/api\//u, 'api'],
  [/^\//u, 'page'],
]
const FAULT_MODULES = ['analytics', 'bug-report', 'diagnostics', 'send-data', 'work-requests']
say(...FAULT_ROUTES.map(([, word]) => word), ...FAULT_MODULES, 'server-faults')
const faultRoute = (label) => {
  if (FAULT_MODULES.includes(label)) return label
  const path = label.slice(label.indexOf(' ') + 1)
  return FAULT_ROUTES.find(([pattern]) => pattern.test(path))?.[1] ?? 'other'
}
/** The time the journal puts in front of a line ("-o short-unix"); a saved "-o cat" log has none. */
const STAMP = /^(\d{10})\.\d{1,6} /u

const refusal = (status, why) => {
  if (why !== 'other') return why
  if (status >= 500 && status !== 507) return 'server-error'
  return ({ 400: 'invalid', 401: 'not-signed-in', 403: 'forbidden', 404: 'not-found', 409: 'conflict', 413: 'too-large', 426: 'client-too-old', 429: 'rate-limited', 507: 'no-room' })[status] ?? 'other'
}
say('server-error', 'invalid', 'not-signed-in', 'forbidden', 'not-found', 'conflict', 'too-large', 'client-too-old', 'rate-limited', 'no-room')

const UPLOAD_ROUTE = /^\/files\/:id(?:\/uploads(?:\/:uploadId(?:\/complete)?)?|\/restore)?$/u
const WRITES = new Set(['PUT', 'POST', 'PATCH'])

const createTally = ({ since, accountsSince, aliases }) => {
  const out = {
    lines: 0, notJson: 0, unknownJson: 0, tooLong: 0, lastMs: 0, cut: false, durations: 0,
    faults: new Map(), status: new Map(), routes: new Map(), hours: new Map(), accounts: new Map(), refused: new Map(), codes: new Map(), plain: new Map(), warnings: new Map(), conflicts: new Map(),
    repeats: 0, repeatedFiles: new Set(), conflictFiles: new Set(), moreAccounts: false,
  }
  const hourOf = (ms) => {
    const start = Math.floor(ms / HOUR_MS) * HOUR_MS
    let found = out.hours.get(start)
    if (!found) out.hours.set(start, found = { start, people: new Set(), requests: 0, rounds: 0, uploads: 0, errors: 0, conflicts: 0, refused: 0, rateLimited: 0, noRoom: 0, status: new Map(), routes: new Map(), roundTimes: [], events: new Map() })
    return found
  }
  const accountOf = (id) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/u.test(id)) return null
    const key = aliases.account(id)
    let found = out.accounts.get(key)
    if (!found) {
      if (out.accounts.size >= MAX_ACCOUNTS) { out.moreAccounts = true; return null }
      out.accounts.set(key, found = { account: key, conflicts: 0, refused: 0, errors: 0 })
    }
    return found
  }
  const routeOf = (key, route, verb) => {
    let found = out.routes.get(key)
    if (!found) out.routes.set(key, found = { route, method: verb, refused: 0, errors: 0 })
    return found
  }
  const add = (line) => {
    out.lines += 1
    if (line.length > MAX_LINE) { out.tooLong += 1; return }
    const start = line.indexOf('{')
    const entry = start < 0 ? undefined : parse(line.slice(start))
    if (!readonly.isObject(entry)) {
      out.notJson += 1
      const fault = FAULT.exec(line)
      const stamped = fault && STAMP.exec(line)
      if (fault && !(stamped && Number(stamped[1]) * 1000 < since)) bump(out.faults, faultRoute(fault[1]))
      const known = PLAIN.find(([beginning]) => line.includes(beginning))
      if (known) bump(out.plain, known[1])
      return
    }
    const at = typeof entry.time === 'string' && entry.time.length <= 40 ? Date.parse(entry.time) : NaN
    if (!Number.isFinite(at)) { out.unknownJson += 1; return }
    if (at < since && at < accountsSince) return
    const isSync = entry.msg === 'sync'
    const isRepeat = entry.msg === 'sync-conflict-repeat'
    if (!isSync && !isRepeat && typeof entry.service !== 'string') { out.unknownJson += 1; return }
    const asked = at >= since
    if (at > out.lastMs) out.lastMs = at
    if (isRepeat) {
      if (!asked) return
      out.repeats += 1
      if (typeof entry.fileKey === 'string' && out.repeatedFiles.size < 10_000) out.repeatedFiles.add(entry.fileKey.slice(0, 40))
      return
    }
    if (!isSync) {
      if (!asked) return
      const key = serviceName(entry.service)
      if (entry.level === 'warn') bump(out.warnings, `${key}\0warn`)
      else bump(hourOf(at).events, `${key}\0info`)
      return
    }
    const status = count(entry.status)
    const route = routePattern(entry.route)
    const verb = method(entry.method)
    const failed = status >= 500 || entry.level === 'error'
    const upload = WRITES.has(verb) && UPLOAD_ROUTE.test(route)
    const conflict = status === 409 && entry.reason !== undefined && reason(entry.reason) !== 'offset' && reason(entry.reason) !== 'incomplete'
    const account = accountOf(entry.account)
    if (account && at >= accountsSince) {
      if (failed) account.errors += 1
      if (conflict) account.conflicts += 1
      if (upload && status >= 400) account.refused += 1
    }
    if (!asked) return
    const ms = Number.isFinite(entry.durationMs) && entry.durationMs >= 0 ? Math.round(entry.durationMs) : 0
    const hour = hourOf(at)
    if (account) hour.people.add(account.account)
    const family = status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'other'
    bump(status >= 400 ? out.status : hour.status, family)
    const key = `${verb}\0${route}`
    const row = routeOf(key, route, verb)
    hour.requests += 1
    let used = hour.routes.get(key)
    if (!used) hour.routes.set(key, used = { count: 0, durations: [] })
    used.count += 1
    const keep = out.durations < MAX_DURATIONS * 20
    if (keep) { used.durations.push(ms); out.durations += 1 }
    if (route === '/changes' && verb === 'GET' && status < 400) { hour.rounds += 1; if (keep) hour.roundTimes.push(ms) }
    if (status >= 400) row.refused += 1
    if (failed) { row.errors += 1; hour.errors += 1 }
    if (entry.code !== undefined) bump(out.codes, failureCode(entry.code))
    if (status === 429) hour.rateLimited += 1
    if (status === 507) hour.noRoom += 1
    if (upload && status >= 200 && status < 300) hour.uploads += 1
    if (conflict) {
      bump(out.conflicts, `${reason(entry.reason)}\0${entry.deleted === true ? 1 : 0}`)
      hour.conflicts += 1
      if (typeof entry.fileKey === 'string' && out.conflictFiles.size < 10_000) out.conflictFiles.add(entry.fileKey.slice(0, 40))
    }
    if (upload && status >= 400) {
      bump(out.refused, `${status}\0${refusal(status, reason(entry.reason))}`)
      hour.refused += 1
    }
  }
  return { out, add }
}

/** Lines from a stream, at most MAX_LINES; longer lines than any the server writes are only counted. */
const feed = async (stream, tally) => {
  const reader = createInterface({ input: stream, crlfDelay: Infinity })
  for await (const line of reader) {
    if (tally.out.lines >= MAX_LINES) { tally.out.cut = true; break }
    if (line) tally.add(line)
  }
  reader.close()
}

const SOURCE_STATES = ['ok', 'missing', 'not-allowed', 'no-journal', 'unreadable', 'empty', 'not-asked']
say(...SOURCE_STATES, 'file', 'stdin', 'journal', 'info', 'warn')

/** `log`: a file, "-" for standard input, or nothing for the journal of the service. */
const readLog = async (ctx, tally) => {
  const { log, from: earliest } = ctx.options
  const from = log === undefined ? 'journal' : log === '-' ? 'stdin' : 'file'
  // A look at a copy leaves the running system alone.
  if (from === 'journal' && !ctx.live) return { from, state: 'not-asked' }
  try {
    if (from === 'stdin') await feed(ctx.input, tally)
    else if (from === 'file') {
      const stream = createReadStream(log)
      await new Promise((resolve, reject) => { stream.once('open', resolve); stream.once('error', reject) })
      await feed(stream, tally)
    } else {
      const child = spawn(ctx.journalctl, ['-u', 'fanotes-site.service', '-o', 'short-unix', '-q', '--no-pager', '--since', `@${Math.floor(earliest / 1000)}`], { stdio: ['ignore', 'pipe', 'ignore'], env: { LC_ALL: 'C' } })
      const done = new Promise((resolve) => { child.once('error', () => resolve('no-journal')); child.once('close', (code) => resolve(code === 0 ? 'ok' : 'not-allowed')) })
      await feed(child.stdout, tally)
      child.kill()
      const state = await done
      // The journal gives an empty answer to who may not read it.
      return { from, state: tally.out.lines ? 'ok' : state === 'ok' ? 'empty' : state }
    }
    return { from, state: tally.out.lines ? 'ok' : 'empty' }
  } catch (error) {
    return { from, state: error?.code === 'ENOENT' ? 'missing' : error?.code === 'EACCES' ? 'not-allowed' : 'unreadable' }
  }
}

/** The whole log once; every section of it comes from here. */
export const readServiceLog = async (ctx) => {
  const hours = hoursOf(ctx.args.hours ?? 24)
  // Whole clock hours, so that two answers never differ by a part of one.
  const running = Math.floor(ctx.now / HOUR_MS) * HOUR_MS
  const since = running - hours * HOUR_MS
  const accountsSince = running - ACCOUNT_DAYS * 24 * HOUR_MS
  const tally = createTally({ since, accountsSince, aliases: ctx.aliases })
  const source = await readLog({ ...ctx, options: { ...ctx.options, from: Math.min(since, accountsSince) } }, tally)
  return { source, hours, since, running, out: tally.out }
}

const duration = (values) => ({ count: values.length, p50Ms: percentileOf(values, 0.5), p95Ms: percentileOf(values, 0.95), maxMs: percentileOf(values, 1) })
const pair = (map, names) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([key, times]) => ({ ...Object.fromEntries(key.split('\0').map((part, index) => [names[index][0], names[index][1](part)])), count: times }))
const sum = (map) => [...map.values()].reduce((a, b) => a + b, 0)
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 13)}:00:00Z`

export const logReport = async (ctx) => {
  const section = ctx.args.section ?? 'all'
  const { source, hours, since, running, out } = await readServiceLog(ctx)
  const wants = (name) => section === 'all' || section === name
  const all = [...out.hours.values()].sort((a, b) => a.start - b.start)
  const crowded = (hour) => hour.people.size >= FLOOR && hour.start < running
  /** Use of the app: only from the crowded hours, added up. */
  const used = { status: new Map(out.status), routes: new Map(), rounds: [], uploads: 0, requests: 0, events: new Map(out.warnings) }
  for (const hour of all.filter(crowded)) {
    used.requests += hour.requests
    used.uploads += hour.uploads
    used.rounds.push(...hour.roundTimes)
    for (const [word, times] of hour.status) bump(used.status, word, times)
    for (const [word, times] of hour.events) bump(used.events, word, times)
    for (const [key, row] of hour.routes) {
      let found = used.routes.get(key)
      if (!found) used.routes.set(key, found = { count: 0, durations: [] })
      found.count += row.count
      for (const value of row.durations) found.durations.push(value)
    }
  }
  const routes = [...out.routes].map(([key, { route, method: verb, refused, errors }]) => {
    const { count: times = 0, durations = [] } = used.routes.get(key) ?? {}
    const { count: _timed, ...timing } = duration(durations)
    return { route, method: verb, count: times, refused, errors, ...timing }
  }).filter((row) => row.count || row.refused || row.errors).sort((a, b) => b.count - a.count || a.route.localeCompare(b.route) || a.method.localeCompare(b.method))
  const series = all.flatMap((hour) => {
    const { start, requests, rounds, errors, conflicts, refused, rateLimited, noRoom } = hour
    if (crowded(hour)) return [{ hour: stamp(start), requests, rounds, errors, conflicts, refused, rateLimited, noRoom }]
    return errors || noRoom ? [{ hour: stamp(start), errors, noRoom, few: true }] : []
  }).slice(-168)
  // Rows only for accounts with trouble, sizes of it only, over a fixed time.
  const troubled = [...out.accounts.values()].filter((one) => one.conflicts || one.refused || one.errors).sort((a, b) => a.account.localeCompare(b.account)).slice(0, 50)
    .map((one) => ({ account: one.account, aboutConflicts: about(one.conflicts), aboutRefused: about(one.refused), aboutErrors: about(one.errors) }))
  const text = (value) => value
  const number = (value) => Number(value)
  return {
    complete: source.state === 'ok' && !out.cut,
    ...(wants('requests') ? { rows: 'routes' } : {}),
    data: {
      source, hours,
      since: stamp(since),
      lastLineWithinSeconds: out.lastMs ? within(Math.max(0, Math.round((ctx.now - out.lastMs) / 1000))) : null,
      lines: { notJson: out.notJson, otherJson: out.unknownJson, tooLong: out.tooLong, syncRequests: used.requests, cutOff: out.cut },
      ...(wants('requests') ? { byStatus: rows(used.status), routes, rounds: duration(used.rounds), series, accounts: troubled, accountsCoverDays: ACCOUNT_DAYS, accountsSeen: out.accounts.size < FLOOR ? null : out.accounts.size, moreAccounts: out.moreAccounts } : {}),
      ...(wants('conflicts') ? { conflicts: { total: sum(out.conflicts), byReason: pair(out.conflicts, [['why', text], ['deleted', number]]), files: out.conflictFiles.size, repeatWarnings: out.repeats, filesRepeated: out.repeatedFiles.size } } : {}),
      ...(wants('uploads') ? { uploads: { accepted: used.uploads, refused: pair(out.refused, [['status', number], ['why', text]]), note: say('A reason finer than the status is logged from the server version that came with this tool.') } } : {}),
      ...(wants('errors') ? { errors: { serverFaults: rows(out.faults), byCode: rows(out.codes), warnings: rows(out.plain), events: pair(used.events, [['service', text], ['level', text]]) } } : {}),
    },
  }
}
