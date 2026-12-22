// The service log of the website: sync requests, rounds, conflicts, refused uploads and errors. It carries account
// ids, file ids, user names in routes and free text of other modules: an account becomes a pseudonym, a route one of
// the patterns below, everything else a declared word or a count. A line that is not one of the known shapes is only
// counted.

import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

import { bump, count, oneOf, percentileOf, readonly, rows, say } from './frame.mjs'
import { parse } from './read.mjs'

const MAX_LINES = 2_000_000
const MAX_LINE = 20_000
const MAX_DURATIONS = 20_000
const MAX_ACCOUNTS = 5000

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

const refusal = (status, why) => {
  if (why !== 'other') return why
  if (status >= 500 && status !== 507) return 'server-error'
  return ({ 400: 'invalid', 401: 'not-signed-in', 403: 'forbidden', 404: 'not-found', 409: 'conflict', 413: 'too-large', 426: 'client-too-old', 429: 'rate-limited', 507: 'no-room' })[status] ?? 'other'
}
say('server-error', 'invalid', 'not-signed-in', 'forbidden', 'not-found', 'conflict', 'too-large', 'client-too-old', 'rate-limited', 'no-room')

const UPLOAD_ROUTE = /^\/files\/:id(?:\/uploads(?:\/:uploadId(?:\/complete)?)?|\/restore)?$/u
const WRITES = new Set(['PUT', 'POST', 'PATCH'])

const createTally = ({ since, aliases }) => {
  const out = {
    lines: 0, read: 0, notJson: 0, unknownJson: 0, tooLong: 0, older: 0, sync: 0, service: 0, firstMs: 0, lastMs: 0, cut: false,
    status: new Map(), routes: new Map(), hours: new Map(), accounts: new Map(), refused: new Map(), codes: new Map(), plain: new Map(), services: new Map(), conflicts: new Map(),
    rounds: [], uploads: 0, repeats: 0, repeatedFiles: new Set(), conflictFiles: new Set(), moreAccounts: false,
  }
  const hourOf = (ms) => {
    const key = `${new Date(ms).toISOString().slice(0, 13)}:00:00Z`
    let found = out.hours.get(key)
    if (!found) out.hours.set(key, found = { hour: key, requests: 0, rounds: 0, errors: 0, conflicts: 0, refused: 0, rateLimited: 0, noRoom: 0 })
    return found
  }
  const accountOf = (id) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/u.test(id)) return null
    const key = aliases.account(id)
    let found = out.accounts.get(key)
    if (!found) {
      if (out.accounts.size >= MAX_ACCOUNTS) { out.moreAccounts = true; return null }
      out.accounts.set(key, found = { account: key, requests: 0, rounds: 0, uploads: 0, conflicts: 0, refused: 0, errors: 0 })
    }
    return found
  }
  const add = (line) => {
    out.lines += 1
    if (line.length > MAX_LINE) { out.tooLong += 1; return }
    const start = line.indexOf('{')
    const entry = start < 0 ? undefined : parse(line.slice(start))
    if (!readonly.isObject(entry)) {
      out.notJson += 1
      const known = PLAIN.find(([beginning]) => line.includes(beginning))
      if (known) bump(out.plain, known[1])
      return
    }
    const at = typeof entry.time === 'string' && entry.time.length <= 40 ? Date.parse(entry.time) : NaN
    if (!Number.isFinite(at)) { out.unknownJson += 1; return }
    if (at < since) { out.older += 1; return }
    const isSync = entry.msg === 'sync'
    const isRepeat = entry.msg === 'sync-conflict-repeat'
    if (!isSync && !isRepeat && typeof entry.service !== 'string') { out.unknownJson += 1; return }
    out.read += 1
    if (!out.firstMs || at < out.firstMs) out.firstMs = at
    if (at > out.lastMs) out.lastMs = at
    if (isRepeat) {
      out.repeats += 1
      if (typeof entry.fileKey === 'string' && out.repeatedFiles.size < 10_000) out.repeatedFiles.add(entry.fileKey.slice(0, 40))
      return
    }
    if (!isSync) {
      out.service += 1
      bump(out.services, `${serviceName(entry.service)}\0${entry.level === 'warn' ? 'warn' : 'info'}`)
      return
    }
    out.sync += 1
    const status = count(entry.status)
    const route = routePattern(entry.route)
    const verb = method(entry.method)
    const ms = Number.isFinite(entry.durationMs) && entry.durationMs >= 0 ? Math.round(entry.durationMs) : 0
    const hour = hourOf(at)
    const account = accountOf(entry.account)
    const failed = status >= 500 || entry.level === 'error'
    bump(out.status, status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'other')
    const key = `${verb}\0${route}`
    let row = out.routes.get(key)
    if (!row) out.routes.set(key, row = { route, method: verb, count: 0, refused: 0, errors: 0, durations: [] })
    row.count += 1
    if (row.durations.length < MAX_DURATIONS) row.durations.push(ms)
    hour.requests += 1
    if (account) account.requests += 1
    const round = route === '/changes' && verb === 'GET' && status < 400
    if (round) { hour.rounds += 1; if (account) account.rounds += 1; if (out.rounds.length < MAX_DURATIONS * 5) out.rounds.push(ms) }
    if (status >= 400) row.refused += 1
    if (failed) { row.errors += 1; hour.errors += 1; if (account) account.errors += 1 }
    if (entry.code !== undefined) bump(out.codes, failureCode(entry.code))
    if (status === 429) hour.rateLimited += 1
    if (status === 507) hour.noRoom += 1
    const upload = WRITES.has(verb) && UPLOAD_ROUTE.test(route)
    if (upload && status >= 200 && status < 300) { out.uploads += 1; if (account) account.uploads += 1 }
    if (status === 409 && entry.reason !== undefined && reason(entry.reason) !== 'offset' && reason(entry.reason) !== 'incomplete') {
      bump(out.conflicts, `${reason(entry.reason)}\0${entry.deleted === true ? 1 : 0}`)
      hour.conflicts += 1
      if (account) account.conflicts += 1
      if (typeof entry.fileKey === 'string' && out.conflictFiles.size < 10_000) out.conflictFiles.add(entry.fileKey.slice(0, 40))
    }
    if (upload && status >= 400) {
      bump(out.refused, `${status}\0${refusal(status, reason(entry.reason))}`)
      hour.refused += 1
      if (account) account.refused += 1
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
  const { log, hours } = ctx.options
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
      const child = spawn(ctx.journalctl, ['-u', 'fanotes-site.service', '-o', 'cat', '-q', '--no-pager', '--since', `-${hours}h`], { stdio: ['ignore', 'pipe', 'ignore'] })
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
  const hours = ctx.args.hours ?? 24
  const tally = createTally({ since: ctx.now - hours * 3_600_000, aliases: ctx.aliases })
  const source = await readLog({ ...ctx, options: { ...ctx.options, hours } }, tally)
  return { source, hours, out: tally.out }
}

const duration = (values) => ({ count: values.length, p50Ms: percentileOf(values, 0.5), p95Ms: percentileOf(values, 0.95), maxMs: percentileOf(values, 1) })
const pair = (map, names) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([key, times]) => ({ ...Object.fromEntries(key.split('\0').map((part, index) => [names[index][0], names[index][1](part)])), count: times }))

export const logReport = async (ctx) => {
  const section = ctx.args.section ?? 'all'
  const { source, hours, out } = await readServiceLog(ctx)
  const wants = (name) => section === 'all' || section === name
  const accounts = [...out.accounts.values()].sort((a, b) => b.requests - a.requests).slice(0, 50)
  const routes = [...out.routes.values()].sort((a, b) => b.count - a.count).map(({ durations, route, method: verb, count: times, refused, errors }) => ({ route, method: verb, count: times, refused, errors, ...duration(durations) }))
  const text = (value) => value
  const number = (value) => Number(value)
  return {
    complete: source.state === 'ok' && !out.cut,
    ...(wants('requests') ? { rows: 'routes' } : {}),
    data: {
      source, hours,
      lines: { total: out.lines, used: out.read, notJson: out.notJson, otherJson: out.unknownJson, tooLong: out.tooLong, olderThanAsked: out.older, syncRequests: out.sync, otherServiceEvents: out.service, cutOff: out.cut },
      from: out.firstMs ? new Date(out.firstMs).toISOString() : null,
      to: out.lastMs ? new Date(out.lastMs).toISOString() : null,
      ...(wants('requests') ? { byStatus: rows(out.status), routes, rounds: duration(out.rounds), series: [...out.hours.values()].sort((a, b) => a.hour.localeCompare(b.hour)).slice(-168), accounts, accountsSeen: out.accounts.size, moreAccounts: out.moreAccounts } : {}),
      ...(wants('conflicts') ? { conflicts: { total: [...out.conflicts.values()].reduce((a, b) => a + b, 0), byReason: pair(out.conflicts, [['why', text], ['deleted', number]]), files: out.conflictFiles.size, repeatWarnings: out.repeats, filesRepeated: out.repeatedFiles.size } } : {}),
      ...(wants('uploads') ? { uploads: { accepted: out.uploads, refused: pair(out.refused, [['status', number], ['why', text]]), note: say('A reason finer than the status is logged from the server version that came with this tool.') } } : {}),
      ...(wants('errors') ? { errors: { byCode: rows(out.codes), warnings: rows(out.plain), events: pair(out.services, [['service', text], ['level', text]]) } } : {}),
    },
  }
}
