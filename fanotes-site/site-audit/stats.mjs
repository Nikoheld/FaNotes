// Statistics from the opt-in diagnostics, the report folders and the site's aggregated counts. Records are written by
// other people's programs: only counts, numbers and the word lists of diagnostics-api.mjs leave here. A group that
// fewer than three installations share is counted together ("few"), and comments are never read out.

import { FLOOR, agesWithin, bounded, bump, coarse, count, crowd, list, object, oneOf, readonly, rows, say, spread, versionWord, windowOf } from './frame.mjs'
import { appended, below, folder, json, parse, root } from './read.mjs'

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/u
const REPORT_FILE = /^(\d{10,16})-[a-f0-9]{12}\.json$/u
const DAY_MS = 86_400_000
say('log', 'crash')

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
      const shown = [...groups].filter(([, group]) => group.installs.size >= FLOOR).sort((a, b) => b[1].count - a[1].count).slice(0, limit)
      const rest = [...groups].filter(([, group]) => group.installs.size < FLOOR)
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
  return { state: found.state, reports: seen.length, withComment: comments, damaged, otherEntries: other, lastDay: seen.filter((age) => age < 86_400).length, lastWeek: seen.filter((age) => age < 7 * 86_400).length, ...agesWithin(seen) }
}

export const errorReport = async (ctx) => {
  const days = windowOf(ctx.args.days ?? 30)
  const errors = createGroups()
  const sync = createGroups()
  const updates = createGroups()
  const installs = new Map()
  const syncing = new Set()
  let cycles = 0
  let conflicts = 0
  const seen = await eachRecord(ctx, days, (record, install) => {
    bump(installs, install)
    const hash = (value) => (typeof value === 'string' && /^[0-9a-f]{12}$/u.test(value) ? `e-${value}` : 'other')
    // A record is another computer's: every number of it has a ceiling.
    const times = (value) => bounded(count(value), 100_000)
    for (const entry of list(record.logs).map(object)) errors.add(['log', '', '', '', errorClass(entry.class), errorCode(entry.code), hash(entry.hash)].join('\0'), install)
    for (const entry of list(record.crashes).map(object)) errors.add(['crash', crashType(entry.type), processName(entry.process), goneReason(entry.reason), errorClass(entry.class), errorCode(entry.code), hash(entry.hash)].join('\0'), install, Math.max(1, times(entry.count)))
    for (const day of list(object(record.sync).days).map(object)) {
      syncing.add(install)
      cycles += times(day.cycles)
      conflicts += times(day.conflicts)
      for (const [word, amount] of Object.entries(object(day.errors))) sync.add(syncWord(word), install, times(amount))
    }
    for (const day of list(object(record.updates).days).map(object)) for (const [word, amount] of Object.entries(object(day.failed))) updates.add(updateWord(word), install, times(amount))
  })
  /** Words that three installations or more reported; the others are named together, without a number. */
  const words = (groups) => {
    const found = groups.out((word) => ({ what: word }), 40)
    return [...found.groups, ...(found.fewGroups ? [{ what: 'few', count: null }] : [])]
  }
  const once = [...installs.values()].filter((amount) => amount === 1).length
  return {
    complete: seen.complete,
    data: {
      days, diagnostics: { ...seen, installs: installs.size, installsSeenOnce: crowd(once, installs.size) },
      errors: errors.out((key) => { const [from, type, where, why, name, code, hash] = key.split('\0'); return { from, type, process: where, reason: why, class: name, code, hash } }),
      syncOnDevices: { cycles: syncing.size < FLOOR ? null : bounded(cycles, 1e9), conflicts: syncing.size < FLOOR ? null : bounded(conflicts, 1e9), failed: words(sync) }, updateFailures: words(updates),
      bugReports: reportFolder(ctx, 'bugReports'), sentData: reportFolder(ctx, 'sendData'),
      note: say('The hash groups equal errors; scripts/diagnostics-report.mjs names the source line for the owner.'),
    },
  }
}

export const performanceReport = async (ctx) => {
  const days = windowOf(ctx.args.days ?? 30)
  // One value per installation (its median), so that one that reports often does not stand for all.
  const measures = { startupMs: new Map(), penP50Ms: new Map(), penP99Ms: new Map(), memoryMb: new Map() }
  const stalled = new Set()
  const stalls = { count: 0, worstMs: 0, mainLagWorstMs: 0 }
  const builds = createGroups()
  const startsBy = new Map()
  const push = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value) }
  const seen = await eachRecord(ctx, days, (record, install) => {
    const app = object(record.app)
    const perf = object(record.perf)
    const key = `${platform(app.platform)}\0${versionWord(app.version)}`
    builds.add(key, install)
    const measure = (name, value) => { const number = bounded(value, 600_000); if (number) push(measures[name], install, number); return number }
    const start = measure('startupMs', object(perf.startup).medianMs ?? object(object(record.usage).perf).startupMs)
    if (start) { if (!startsBy.has(key)) startsBy.set(key, new Map()); push(startsBy.get(key), install, start) }
    const pen = object(perf.penLatency)
    measure('penP50Ms', pen.p50)
    measure('penP99Ms', pen.p99)
    measure('memoryMb', object(perf.memory).totalMb)
    const stall = object(perf.stalls)
    if (count(stall.count) || count(stall.maxMs)) stalled.add(install)
    stalls.count += bounded(count(stall.count), 100_000)
    stalls.worstMs = Math.max(stalls.worstMs, bounded(stall.maxMs, 600_000))
    stalls.mainLagWorstMs = Math.max(stalls.mainLagWorstMs, bounded(object(stall.mainLag).maxMs, 600_000))
  })
  /** Median and 95th percentile over installations, from three of them on. */
  const over = (byInstall) => {
    const values = [...byInstall.values()].map((own) => spread(own).p50)
    return values.length < FLOOR ? { installs: null, p50: null, p95: null } : { installs: values.length, p50: spread(values).p50, p95: spread(values).p95 }
  }
  const built = builds.out((key) => { const [system, version] = key.split('\0'); const { p50, p95 } = over(startsBy.get(key) ?? new Map()); return { platform: system, version, startP50Ms: p50, startP95Ms: p95 } }, 30)
  return {
    complete: seen.complete,
    data: {
      days, diagnostics: seen,
      startupMs: over(measures.startupMs), penP50Ms: over(measures.penP50Ms), penP99Ms: over(measures.penP99Ms), memoryMb: over(measures.memoryMb),
      stalls: stalled.size < FLOOR ? { count: null, worstMs: null, mainLagWorstMs: null } : stalls,
      // How many records the small builds hold would follow from the total.
      builds: { groups: built.groups, fewGroups: built.fewGroups, fewCount: null },
      note: say('Request durations of the server are in "log".'),
    },
  }
}

// ---------------------------------------------------------------- the site's own counts

const METRICS = ['websiteViews', 'webAppOpens', 'desktopAppOpens', 'downloads']
const artifact = oneOf(['appimage', 'portable', 'windows-installer', 'windows-portable', 'installer', 'linux', 'windows', 'android', 'kanti'])
const desktop = oneOf(['linux', 'windows'])
/** ISO 3166-1. A fixed list: what is declared never grows from data. */
const COUNTRIES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ')
const country = oneOf(COUNTRIES)

export const usageReport = async (ctx) => {
  const days = windowOf(ctx.args.days ?? 30)
  const read = json(below(root(ctx.folders.analytics), 'aggregates.json'), 8 * 1024 * 1024)
  const dayBefore = (back) => new Date(ctx.now - back * DAY_MS).toISOString().slice(0, 10)
  const since = dayBefore(days)
  // The breakdowns always cover the same 90 days: windows the caller chooses would show single visits by subtraction.
  const brokenDownSince = dayBefore(90)
  const totals = Object.fromEntries(METRICS.map((metric) => [metric, 0]))
  const series = []
  const countries = new Map()
  const downloads = new Map()
  const systems = new Map()
  const versions = new Map()
  const number = (value) => bounded(count(value), 1e9)
  for (const [day, value] of Object.entries(object(object(read.value).days)).sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) continue
    const entry = object(value)
    if (day >= brokenDownSince) {
      // One visit raises several counters: the largest, not their sum.
      for (const [code, counters] of Object.entries(object(entry.countries))) bump(countries, country(code), Math.max(...METRICS.map((metric) => number(object(counters)[metric]))))
      for (const [key, times] of Object.entries(object(entry.downloadsByArtifact))) bump(downloads, artifact(key), number(times))
      for (const [key, times] of Object.entries(object(entry.appOpensByPlatform))) bump(systems, desktop(key), number(times))
      for (const [key, times] of Object.entries(object(entry.appOpensByVersion))) bump(versions, versionWord(key), number(times))
    }
    if (day < since) continue
    const counted = (metric) => Math.min(count(entry[metric]), 1_000_000_000)
    for (const metric of METRICS) totals[metric] += counted(metric)
    series.push({ day, ...Object.fromEntries(METRICS.map((metric) => [metric, counted(metric)])) })
  }
  const enough = (map) => [
    ...rows(new Map([...map].filter(([, times]) => times >= FLOOR).map(([key, times]) => [key, coarse(times)])), 40),
    ...([...map.values()].some((times) => times > 0 && times < FLOOR) ? [{ what: 'few', count: null }] : []),
  ]
  return {
    data: { days, state: read.state, totals, breakdownDays: 90, countries: enough(countries), downloads: enough(downloads), desktopPlatforms: enough(systems), desktopVersions: enough(versions), series: series.slice(-120) },
  }
}
