// Statistics from the opt-in diagnostics, the report folders and the site's aggregated counts. Records are written by
// other people's programs: only counts, numbers and the word lists of diagnostics-api.mjs leave here. A group that
// fewer than three installations share is counted together ("few"), and comments are never read out.

import { ages, bump, count, list, object, oneOf, readonly, rows, say, spread, versionWord } from './frame.mjs'
import { appended, below, folder, json, parse, root } from './read.mjs'

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/u
const REPORT_FILE = /^(\d{10,16})-[a-f0-9]{12}\.json$/u
const FEW = 3
const DAY_MS = 86_400_000
say('few', 'log', 'crash')

const errorClass = oneOf(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'DOMException', 'AbortError', 'NetworkError', 'QuotaExceededError', 'NotFoundError', 'SecurityError', 'NotAllowedError', 'InvalidStateError', 'DataError', 'OperationError'])
const errorCode = oneOf(['', 'ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'ENOMEM', 'ENOENT', 'EEXIST', 'EBUSY', 'ENOTDIR', 'EISDIR', 'EXDEV', 'EBADF', 'EAGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ENOTEMPTY', 'ENAMETOOLONG', 'ELOOP', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END', 'ERR_IPC_CHANNEL_CLOSED'])
const crashType = oneOf(['uncaughtException', 'unhandledRejection', 'render-process-gone', 'child-process-gone', 'renderer-error', 'renderer-rejection'])
const processName = oneOf(['main', 'renderer', 'Utility', 'Zygote', 'Sandbox helper', 'GPU', 'Pepper Plugin', 'Pepper Plugin Broker', 'Unknown'])
const goneReason = oneOf(['', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction'])
const platform = oneOf(['linux', 'win32', 'darwin', 'android', 'web'])
const syncWord = oneOf(['offline', 'timeout', 'unauthorized', 'throttled', 'format', 'too-large', 'quota', 'server-full', 'conflict', 'server', 'request', 'files-left'])
const updateWord = oneOf(['disk-full', 'redirect', 'http-filter', 'rate-limit', 'captive-portal', 'http', 'tls-intercept', 'offline', 'dns-hijack', 'dns', 'connection', 'timeout', 'unknown', 'self-test-failed', 'installed-self-test-failed', 'checksum', 'staged-missing', 'replace-failed', 'symlink', 'backup-failed', 'copy-failed', 'install-dir', 'app-did-not-quit', 'installer-failed', 'helper-failed', 'helper-did-not-start', 'install-incomplete'])

/** The records of the last `days` days, one at a time. */
const eachRecord = async (ctx, days, visit) => {
  const base = root(ctx.folders.diagnostics)
  const found = folder(base)
  const since = ctx.now - days * DAY_MS
  const seen = { state: found.state, records: 0, damagedLines: 0, unreadableDays: 0, complete: true }
  for (const entry of found.entries.filter((item) => item.isFile() && DAY_FILE.test(item.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    if (Date.parse(`${entry.name.slice(0, 10)}T23:59:59Z`) < since) continue
    if (Date.now() > ctx.deadline) { seen.complete = false; break }
    const read = await appended(below(base, entry.name), 64 * 1024 * 1024)
    if (read.state !== 'ok') { seen.unreadableDays += 1; continue }
    if (read.cut) seen.complete = false
    for (const line of read.lines) {
      const record = parse(line)
      if (!readonly.isObject(record) || !Number.isFinite(record.receivedAt)) { seen.damagedLines += 1; continue }
      if (record.receivedAt < since) continue
      seen.records += 1
      visit(record, typeof record.installId === 'string' ? record.installId.slice(0, 64) : '')
    }
  }
  return seen
}

const createGroups = () => {
  const groups = new Map()
  return {
    add: (key, install, times = 1) => {
      let found = groups.get(key)
      if (!found) { if (groups.size >= 20_000) return; groups.set(key, found = { count: 0, installs: new Set() }) }
      found.count += times
      found.installs.add(install)
    },
    /** `describe(key)` for the groups of three installations or more; the rest is one sum. */
    out: (describe, limit = 60) => {
      const shown = [...groups].filter(([, group]) => group.installs.size >= FEW).sort((a, b) => b[1].count - a[1].count).slice(0, limit)
      const rest = [...groups].filter(([, group]) => group.installs.size < FEW)
      return { groups: shown.map(([key, group]) => ({ ...describe(key), count: group.count, installs: group.installs.size })), fewGroups: rest.length, fewCount: rest.reduce((sum, [, group]) => sum + group.count, 0) }
    },
  }
}

const reportFolder = (ctx, name) => {
  const base = root(ctx.folders[name])
  const found = folder(base)
  const seen = []
  let comments = 0
  let damaged = 0
  let other = 0
  for (const entry of found.entries) {
    const match = entry.isFile() ? REPORT_FILE.exec(entry.name) : null
    if (!match) { other += 1; continue }
    seen.push(Math.max(0, Math.round((ctx.now - Number(match[1])) / 1000)))
    if (seen.length > 5000 || Date.now() > ctx.deadline) continue
    const record = json(below(base, entry.name), 4 * 1024 * 1024)
    if (record.state !== 'ok') damaged += 1
    else if (object(record.value).comment) comments += 1
  }
  return { state: found.state, reports: seen.length, withComment: comments, damaged, otherEntries: other, lastDay: seen.filter((age) => age < 86_400).length, lastWeek: seen.filter((age) => age < 7 * 86_400).length, ...ages(seen) }
}

export const errorReport = async (ctx) => {
  const days = ctx.args.days ?? 30
  const errors = createGroups()
  const sync = new Map()
  const updates = new Map()
  const installs = new Map()
  let cycles = 0
  let conflicts = 0
  const seen = await eachRecord(ctx, days, (record, install) => {
    bump(installs, install)
    const hash = (value) => (typeof value === 'string' && /^[0-9a-f]{12}$/u.test(value) ? `e-${value}` : 'other')
    for (const entry of list(record.logs).map(object)) errors.add(['log', '', '', '', errorClass(entry.class), errorCode(entry.code), hash(entry.hash)].join('\0'), install)
    for (const entry of list(record.crashes).map(object)) errors.add(['crash', crashType(entry.type), processName(entry.process), goneReason(entry.reason), errorClass(entry.class), errorCode(entry.code), hash(entry.hash)].join('\0'), install, Math.max(1, count(entry.count)))
    for (const day of list(object(record.sync).days).map(object)) {
      cycles += count(day.cycles)
      conflicts += count(day.conflicts)
      for (const [word, times] of Object.entries(object(day.errors))) bump(sync, syncWord(word), count(times))
    }
    for (const day of list(object(record.updates).days).map(object)) for (const [word, times] of Object.entries(object(day.failed))) bump(updates, updateWord(word), count(times))
  })
  return {
    complete: seen.complete,
    data: {
      days, diagnostics: { ...seen, installs: installs.size, installsSeenOnce: [...installs.values()].filter((times) => times === 1).length },
      errors: errors.out((key) => { const [from, type, where, why, name, code, hash] = key.split('\0'); return { from, type, process: where, reason: why, class: name, code, hash } }),
      syncOnDevices: { cycles, conflicts, failed: rows(sync) }, updateFailures: rows(updates),
      bugReports: reportFolder(ctx, 'bugReports'), sentData: reportFolder(ctx, 'sendData'),
      note: say('The hash groups equal errors; scripts/diagnostics-report.mjs names the source line for the owner.'),
    },
  }
}

export const performanceReport = async (ctx) => {
  const days = ctx.args.days ?? 30
  const starts = []
  const pen50 = []
  const pen99 = []
  const memory = []
  const stalls = { count: 0, worstMs: 0, mainLagWorstMs: 0 }
  const builds = createGroups()
  const startsBy = new Map()
  const seen = await eachRecord(ctx, days, (record, install) => {
    const app = object(record.app)
    const perf = object(record.perf)
    const key = `${platform(app.platform)}\0${versionWord(app.version)}`
    builds.add(key, install)
    const start = object(perf.startup).medianMs ?? object(object(record.usage).perf).startupMs
    if (Number.isFinite(start) && start > 0) { starts.push(count(start)); if (!startsBy.has(key)) startsBy.set(key, []); startsBy.get(key).push(count(start)) }
    const pen = object(perf.penLatency)
    if (Number.isFinite(pen.p50) && pen.p50 > 0) pen50.push(pen.p50)
    if (Number.isFinite(pen.p99) && pen.p99 > 0) pen99.push(pen.p99)
    if (Number.isFinite(object(perf.memory).totalMb)) memory.push(count(perf.memory.totalMb))
    const stall = object(perf.stalls)
    stalls.count += count(stall.count)
    stalls.worstMs = Math.max(stalls.worstMs, count(stall.maxMs))
    stalls.mainLagWorstMs = Math.max(stalls.mainLagWorstMs, count(object(stall.mainLag).maxMs))
  })
  const { total: _a, ...startupMs } = spread(starts)
  const { total: _b, ...penP50Ms } = spread(pen50)
  const { total: _c, ...penP99Ms } = spread(pen99)
  const { total: _d, ...memoryMb } = spread(memory)
  return {
    complete: seen.complete,
    data: {
      days, diagnostics: seen, startupMs, penP50Ms, penP99Ms, memoryMb, stalls,
      builds: builds.out((key) => { const [system, version] = key.split('\0'); const values = startsBy.get(key) ?? []; const { p50, p95 } = spread(values); return { platform: system, version, startP50Ms: p50, startP95Ms: p95 } }, 30),
      note: say('Request durations of the server are in "log".'),
    },
  }
}

// ---------------------------------------------------------------- the site's own counts

const METRICS = ['websiteViews', 'webAppOpens', 'desktopAppOpens', 'downloads']
const artifact = oneOf(['appimage', 'portable', 'windows-installer', 'windows-portable', 'installer', 'linux', 'windows', 'android', 'kanti'])
const desktop = oneOf(['linux', 'windows'])

export const usageReport = async (ctx) => {
  const days = ctx.args.days ?? 30
  const read = json(below(root(ctx.folders.analytics), 'aggregates.json'), 8 * 1024 * 1024)
  const since = new Date(ctx.now - days * DAY_MS).toISOString().slice(0, 10)
  const totals = Object.fromEntries(METRICS.map((metric) => [metric, 0]))
  const series = []
  const countries = new Map()
  const downloads = new Map()
  const systems = new Map()
  const versions = new Map()
  for (const [day, value] of Object.entries(object(object(read.value).days)).sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day) || day < since) continue
    const entry = object(value)
    for (const metric of METRICS) totals[metric] += count(entry[metric])
    series.push({ day, ...Object.fromEntries(METRICS.map((metric) => [metric, count(entry[metric])])) })
    for (const [country, counters] of Object.entries(object(entry.countries))) bump(countries, /^[A-Z]{2}$/u.test(country) ? say(country) : 'other', METRICS.reduce((sum, metric) => sum + count(object(counters)[metric]), 0))
    for (const [key, times] of Object.entries(object(entry.downloadsByArtifact))) bump(downloads, artifact(key), count(times))
    for (const [key, times] of Object.entries(object(entry.appOpensByPlatform))) bump(systems, desktop(key), count(times))
    for (const [key, times] of Object.entries(object(entry.appOpensByVersion))) bump(versions, versionWord(key), count(times))
  }
  const enough = (map) => {
    const out = new Map()
    for (const [key, times] of map) bump(out, times < FEW ? 'few' : key, times)
    return rows(out, 40)
  }
  return {
    data: { days, state: read.state, totals, countries: enough(countries), downloads: enough(downloads), desktopPlatforms: enough(systems), desktopVersions: enough(versions), series: series.slice(-120) },
  }
}
