'use strict'

// Send data (crash reports, error diagnostics, performance stats, usage stats).
// No Electron import: main.cjs passes the Electron pieces in, so the checks run in plain Node.
// Nothing here ever reads notes, file names, vault paths, OCR text or ink. Stack traces are cut down
// to "file:line" of the app's own code plus a function name; exception messages are never sent.
// docs: fanotes/docs/DIAGNOSTICS.md

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { randomBytes } = require('node:crypto')
const { createLagMonitor, lagOpOf } = require('./main-lag.cjs')

const SETTINGS_VERSION = 1
const SCHEMA = 2
const ENDPOINT = 'https://fanotes.fasrv.ch/api/v1/diagnostics'
const DAY_MS = 24 * 60 * 60 * 1000
const CRASH_MIN_INTERVAL_MS = 60 * 60 * 1000
const RETRY_COOLDOWN_MS = 30 * 60 * 1000
const FORCE_SEND_AFTER_MS = 3 * DAY_MS
const IDLE_SECONDS = 30
const SEND_DELAY_MS = 20_000
const PERSIST_DELAY_MS = 30_000
const MAX_CRASH_KEYS = 30
const MAX_COUNTERS = 120
const MAX_ERROR_KEYS = 40
const MAX_LOGS = 60
const MAX_PEN_SAMPLES = 1000
const MAX_STARTUPS = 20
const MAX_STALLS = 200
const STALL_PHASES = ['sync', 'save', 'index', 'open', 'other']
const STALL_LAG_MIN_MS = 500
/** Windows ends the session: helpers are terminated with this code (DBG_TERMINATE_PROCESS). Never a crash. */
const WINDOWS_SESSION_END_EXIT = 0x40010004
/** After a session end was announced (or seen in an exit code), helper exits are part of it for this long. */
const SESSION_END_WINDOW_MS = 2 * 60_000
/** Helpers can be ended a moment before the app hears of it: these are taken back. */
const SESSION_END_LOOKBACK_MS = 15_000
const MAX_QUEUE_BYTES = 256 * 1024
const MAX_BODY_BYTES = 48 * 1024

const INSTALL_ID = /^[0-9a-f]{32}$/u
const COUNTER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/u
const ERROR_CLASSES = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'DOMException', 'AbortError', 'NetworkError', 'QuotaExceededError', 'NotFoundError', 'SecurityError', 'NotAllowedError', 'InvalidStateError', 'DataError', 'OperationError']
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,39}$/u
const ERROR_HASH = /^[0-9a-f]{12}$/u
// The app version a crash or error happened in (a queued entry may be sent after an update).
const APP_VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/u
const ERROR_KEY = /^[A-Za-z]{2,24}\|[A-Z0-9_]{0,40}\|[0-9a-f]{12}$/u
const BUNDLE_FILE = /^[A-Za-z0-9_]{1,40}-[A-Za-z0-9_-]{6,12}\.m?js$/u
const APP_FILE = /^[A-Za-z0-9_.-]{1,60}\.(?:c|m)?js$/u
const FUNCTION_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,60}(?:\.[A-Za-z_$][A-Za-z0-9_$]{0,60}){0,2}$/u
const CRASH_TYPES = ['uncaughtException', 'unhandledRejection', 'render-process-gone', 'child-process-gone', 'renderer-error', 'renderer-rejection']
const GONE_REASONS = ['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction']
const CHILD_TYPES = ['Utility', 'Zygote', 'Sandbox helper', 'GPU', 'Pepper Plugin', 'Pepper Plugin Broker', 'Unknown']

// sync-diag:begin (identical in fanotes/electron/diagnostics.cjs and fanotes-site/diagnostics-api.mjs; a check compares them)
// Sync conflicts, sync and update counts. Every value is a word from a fixed list or a number. An entry with any other
// word is dropped whole, and a key that is not listed here never gets through.
const DAY_NAME = /^20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u
const AGE_WORDS = ['under-1h', 'under-1d', 'under-7d', 'under-30d', 'over-30d', 'unknown']
const PLATFORM_WORDS = ['linux', 'windows', 'android', 'web', 'other', 'unknown']
const CONFLICT_WORDS = {
  kind: ['md', 'famd', 'fanote', 'pdf', 'pdf-ink', 'story-scene', 'story-other', 'meta', 'attachment', 'other'],
  size: ['under-10k', 'under-100k', 'under-1m', 'under-10m', 'over-10m', 'unknown'],
  type: ['edit-edit', 'create-create', 'edit-delete', 'delete-edit', 'blank', 'shrunk', 'corrupt', 'unknown'],
  reason: [
    'none', 'base-never', 'base-missing', 'base-unusable', 'not-mergeable',
    'text-same-place', 'text-too-large', 'ink-frame', 'ink-strokes', 'ink-other', 'textbox-same', 'annotation-same', 'payload-other', 'payload-missing', 'unparsable', 'check-failed',
    'archive-kind', 'archive-entry', 'archive-unreadable', 'meta-unmergeable',
    'story-doubled', 'story-newest', 'story-damaged',
    'local-unreadable', 'local-blank', 'remote-unreadable', 'remote-blank',
    'upload-blank', 'upload-shrunk', 'upload-corrupt', 'unknown',
  ],
  base: ['present', 'missing', 'never', 'unknown'],
  baseAge: AGE_WORDS,
  localPlatform: PLATFORM_WORDS,
  remotePlatform: PLATFORM_WORDS,
  note: ['editing', 'open', 'closed', 'unknown'],
  first: ['no', 'sign-in', 'update'],
  outcome: ['merged', 'newest', 'copy', 'kept-local', 'restored', 'resolved-mine', 'resolved-theirs', 'resolved-both', 'resolved-merged'],
  resolveTime: ['none', ...AGE_WORDS],
}
const CONFLICTS_PER_DAY = 20
const MAX_CONFLICT_ENTRIES = 60
const MAX_DAYS = 14
const SYNC_COUNTS = ['cycles', 'conflicts', 'merged', 'copies', 'resolved', 'omitted']
const SYNC_ERROR_WORDS = ['offline', 'timeout', 'unauthorized', 'throttled', 'format', 'too-large', 'quota', 'server-full', 'conflict', 'server', 'request', 'files-left', 'other']
const UPDATE_COUNTS = ['downloaded', 'installed']
const UPDATE_FAILURE_WORDS = [
  'disk-full', 'redirect', 'http-filter', 'rate-limit', 'captive-portal', 'http', 'tls-intercept', 'offline', 'dns-hijack', 'dns', 'connection', 'timeout', 'unknown',
  'self-test-failed', 'installed-self-test-failed', 'checksum', 'staged-missing', 'replace-failed', 'symlink', 'backup-failed', 'copy-failed', 'install-dir', 'app-did-not-quit', 'installer-failed', 'helper-failed', 'helper-did-not-start', 'install-incomplete',
]
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const countOf = (value) => (Number.isFinite(value) && value > 0 ? Math.min(1_000_000, Math.round(value)) : 0)
const countWords = (value, words) => {
  const source = isRecord(value) ? value : {}
  return Object.fromEntries(words.filter((word) => Object.hasOwn(source, word) && countOf(source[word])).map((word) => [word, countOf(source[word])]))
}
/** One conflict: all words known, or null. `repeat` says how often this device saw the same conflict before (counted there). */
const cleanConflict = (entry) => {
  if (!isRecord(entry) || typeof entry.day !== 'string' || !DAY_NAME.test(entry.day)) return null
  const out = { day: entry.day }
  for (const [field, words] of Object.entries(CONFLICT_WORDS)) {
    if (!words.includes(entry[field])) return null
    out[field] = entry[field]
  }
  out.repeat = Math.min(99, countOf(entry.repeat))
  return out
}
const cleanDays = (days, clean) => (Array.isArray(days) ? days : [])
  .filter((item) => isRecord(item) && typeof item.day === 'string' && DAY_NAME.test(item.day))
  .slice(-MAX_DAYS)
  .map((item) => ({ day: item.day, ...clean(item) }))
const cleanSyncDays = (days) => cleanDays(days, (item) => ({ ...countWords(item, SYNC_COUNTS), errors: countWords(item.errors, SYNC_ERROR_WORDS) }))
const cleanUpdateDays = (days) => cleanDays(days, (item) => ({ ...countWords(item, UPDATE_COUNTS), failed: countWords(item.failed, UPDATE_FAILURE_WORDS) }))
/** Start phases (ms since the program began) and what kind of start it was. */
const START_PHASES = ['ready', 'window', 'dom', 'paint', 'shell', 'vault']
const START_KINDS = ['boot', 'update', 'usual']
const cleanStartPhases = (value) => {
  const source = isRecord(value) ? value : {}
  return Object.fromEntries(START_PHASES.filter((phase) => Number.isFinite(source[phase]) && source[phase] >= 0).map((phase) => [phase, Math.min(600_000, Math.round(source[phase]))]))
}
/** Main-process freezes by length, and by what had just begun. */
const LAG_BUCKETS = ['under-1s', 'under-5s', 'under-30s', 'over-30s']
const LAG_WORDS = ['start', 'window', 'tree', 'read', 'write', 'sync', 'keyring', 'search', 'recognition', 'dialog', 'update', 'share', 'ai', 'settings', 'other', 'none']
// sync-diag:end

// ---------------------------------------------------------------- test runs

/** Set by every script that starts the app (scripts/lib/test-run.mjs); a guard check looks for it. */
const TEST_RUN_ENV = 'FANOTES_TEST_RUN'
/**
 * Whether this is an automated run: it never sends anything, whatever the settings say. The flag is explicit. The rest
 * are signs no installed app of a user shows: not packaged (a source checkout), one of the test harness variables, a
 * GitHub runner, or a debugging port opened for remote control.
 */
const isTestRun = ({ env = process.env, argv = process.argv, packaged = true } = {}) => (
  !packaged
  || Object.keys(env).some((name) => name === TEST_RUN_ENV || name === 'FANOTES_E2E' || name === 'FANOTES_TEST' || name.startsWith('FANOTES_TEST_'))
  || env.GITHUB_ACTIONS === 'true'
  || argv.some((arg) => typeof arg === 'string' && /^--remote-debugging-(?:port|pipe)(?:=|$)/u.test(arg))
)

// ---------------------------------------------------------------- settings

const DIAGNOSTICS_SETTING_DEFAULTS = Object.freeze({
  diagnosticsEnabled: false,
  diagnosticsCrashes: false,
  diagnosticsLogs: false,
  diagnosticsPerf: false,
  diagnosticsUsage: false,
  diagnosticsSettingsVersion: 0,
  diagnosticsNoticeSeen: false,
})

/**
 * One-time switch to "send data on" for every install that has not been migrated yet (including a
 * fresh one). The version flag makes it run exactly once: a later OFF choice has the version already
 * set and is never touched again.
 */
const migrateDiagnosticsSettings = (settings) => {
  if (!settings || typeof settings !== 'object') return settings
  if (Number(settings.diagnosticsSettingsVersion) >= SETTINGS_VERSION) return settings
  return {
    ...settings,
    diagnosticsEnabled: true,
    diagnosticsCrashes: true,
    diagnosticsLogs: true,
    diagnosticsPerf: true,
    diagnosticsUsage: true,
    diagnosticsSettingsVersion: SETTINGS_VERSION,
    diagnosticsNoticeSeen: false,
  }
}

/**
 * The config could not be read, so the user's choice is unknown: stay off (and never re-run the force-on migration,
 * which would re-enable data sending for someone who had turned it off). The unreadable file is kept as a backup.
 */
const diagnosticsAfterUnreadableConfig = (settings) => ({
  ...settings,
  diagnosticsEnabled: false,
  diagnosticsCrashes: false,
  diagnosticsLogs: false,
  diagnosticsPerf: false,
  diagnosticsUsage: false,
  diagnosticsSettingsVersion: Math.max(SETTINGS_VERSION, Number(settings?.diagnosticsSettingsVersion) || 0),
  diagnosticsNoticeSeen: true,
})

/** A save from a renderer must never lower the version (that would let the migration run again). */
const keepDiagnosticsVersion = (next, previous) => (
  Number(next?.diagnosticsSettingsVersion) < Number(previous?.diagnosticsSettingsVersion)
    ? { ...next, diagnosticsSettingsVersion: Number(previous.diagnosticsSettingsVersion) }
    : next
)

/** The master switch gates every category. */
const policyFromSettings = (settings) => {
  const on = settings?.diagnosticsEnabled === true
  return {
    any: on && (settings.diagnosticsCrashes === true || settings.diagnosticsLogs === true || settings.diagnosticsPerf === true || settings.diagnosticsUsage === true),
    crashes: on && settings.diagnosticsCrashes === true,
    errors: on && settings.diagnosticsLogs === true,
    perf: on && settings.diagnosticsPerf === true,
    usage: on && settings.diagnosticsUsage === true,
  }
}

/** Nothing leaves the device before the user has answered the notice about it (closed it, or opened the settings). */
const mayReport = (settings) => settings?.diagnosticsNoticeSeen === true

// ---------------------------------------------------------------- scrubbing

/** cyrb53: stable 12 hex digits to group equal crashes across installs. */
const hashText = (text) => {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0').slice(-12)
}

const normalizePath = (value) => String(value ?? '').replace(/^file:\/\/\/?/u, '/').replace(/\\/gu, '/').toLowerCase()

/**
 * Frames of the app's own code only, as `{ file, line, fn }`. Paths are dropped entirely (only the base
 * name stays), frames outside the app folder (vault scripts, add-ons, other users' folders, node internals)
 * are dropped, and so is every function name that is not a plain identifier.
 */
const scrubStack = (stack, options = {}) => {
  const roots = (options.appRoots ?? []).map(normalizePath).filter((root) => root.length >= 3)
  const frames = []
  for (const rawLine of String(stack ?? '').split('\n').slice(0, 60)) {
    const match = /^\s*at\s+(?:async\s+)?(?:new\s+)?(?:(\S+)\s+\()?(.+?):(\d{1,7}):\d{1,7}\)?\s*$/u.exec(rawLine)
    if (!match) continue
    const location = normalizePath(match[2])
    const inApp = location.includes('/app.asar/') || location.includes('.asar/') || roots.some((root) => location.startsWith(root.endsWith('/') ? root : `${root}/`))
    if (!inApp) continue
    const file = path.posix.basename(String(match[2]).replace(/\\/gu, '/').replace(/^file:\/\/\/?/u, '/'))
    if (!APP_FILE.test(file)) continue
    const fn = match[1] && FUNCTION_NAME.test(match[1]) ? match[1] : ''
    frames.push({ file, line: Number(match[3]), fn })
    if (frames.length >= 4) break
  }
  return frames
}

const describeMainError = (error, options = {}) => {
  const source = error && typeof error === 'object' ? error : {}
  const name = ERROR_CLASSES.includes(source.name) ? source.name : 'Error'
  const code = typeof source.code === 'string' && ERROR_CODE.test(source.code) ? source.code : ''
  const frames = scrubStack(source.stack, options)
  // The message is deliberately not part of the hash: it can hold file names or note titles.
  const hash = hashText(`${name}|${code}|${frames.map((frame) => `${frame.file}:${frame.line}`).join('|')}`)
  return { class: name, code, frames, hash }
}

// ---------------------------------------------------------------- validation of renderer input

const clampNumber = (value, max) => (Number.isFinite(value) && value >= 0 ? Math.min(max, Math.round(value)) : 0)

const cleanFrames = (frames, pattern, max = 4) => (Array.isArray(frames) ? frames : [])
  .filter((frame) => frame && typeof frame.file === 'string' && pattern.test(frame.file) && Number.isInteger(frame.line) && frame.line >= 0 && frame.line < 10_000_000)
  .slice(0, max)
  .map((frame) => ({ file: frame.file, line: frame.line, ...(Number.isInteger(frame.col) && frame.col >= 0 && frame.col < 10_000_000 ? { col: frame.col } : {}), ...(typeof frame.fn === 'string' && FUNCTION_NAME.test(frame.fn) ? { fn: frame.fn } : {}) }))

const RENDERER_MAX_FRAMES = 8
// safe-message:begin (same code as fanotes/src/lib/diagnostics.mjs; a check compares the patterns)
// An error message leaves the device only when it is one of these fixed shapes of the engine's own messages.
// The only variable parts are identifiers of the program's code (never text a user typed). Any other message,
// such as one that holds a note title, a path, an e-mail address or a sentence, is dropped completely.
// Identifiers of the program's code only: lowerCamel or snake_case, letters only, 2 to 24 characters.
const SAFE_ID = '[a-z_][A-Za-z_]{1,23}'
const SAFE_PATH = `${SAFE_ID}(?:\\.${SAFE_ID}){0,3}`
const SAFE_MESSAGES = [
  new RegExp(`^Cannot read properties of (?:undefined|null) \\(reading '${SAFE_ID}'\\)$`, 'u'),
  new RegExp(`^Cannot set properties of (?:undefined|null) \\(setting '${SAFE_ID}'\\)$`, 'u'),
  new RegExp(`^${SAFE_PATH} is not (?:defined|a function|a constructor|iterable)$`, 'u'),
  new RegExp(`^Cannot access '${SAFE_ID}' before initialization$`, 'u'),
  /^(?:Assignment to constant variable\.|Maximum call stack size exceeded|Invalid array length|Invalid string length|Unexpected end of JSON input|Script error\.|Failed to fetch|Load failed|The operation was aborted\.|Out of memory|Array buffer allocation failed|Cannot convert undefined or null to object|Reduce of empty array with no initial value|Illegal invocation|The quota has been exceeded\.)$/u,
]
/** The message itself when it is a known fixed shape, else ''. A leading "Uncaught " and "TypeError: " are ignored. */
const safeErrorMessage = (message) => {
  const text = (typeof message === 'string' ? message : '').slice(0, 200).replace(/^Uncaught\s+/u, '').replace(/^[A-Za-z]{2,24}Error:\s+/u, '').trim()
  return SAFE_MESSAGES.some((pattern) => pattern.test(text)) ? text : ''
}
// safe-message:end
// Last guard in the main process: only a known fixed engine message passes (the renderer and the server check it too).
const cleanMessage = (value) => safeErrorMessage(value)

const emptyLag = () => ({ maxMs: 0, p95Ms: 0, lengths: {}, ops: {}, paused: 0 })
const addCounts = (target, source) => { for (const [word, count] of Object.entries(source ?? {})) target[word] = (target[word] ?? 0) + count; return target }
const mergeLag = (left, right) => ({
  maxMs: Math.max(left?.maxMs ?? 0, right?.maxMs ?? 0),
  p95Ms: Math.max(left?.p95Ms ?? 0, right?.p95Ms ?? 0),
  lengths: addCounts({ ...left?.lengths }, right?.lengths),
  ops: addCounts({ ...left?.ops }, right?.ops),
  paused: (left?.paused ?? 0) + (right?.paused ?? 0),
})
const lagBucket = (ms) => (ms < 1000 ? 'under-1s' : ms < 5000 ? 'under-5s' : ms < 30_000 ? 'under-30s' : 'over-30s')
/** Day blocks `{ '2026-12-12': { cycles: 3, errors: { offline: 1 } } }` added up; `nested` is the key of the inner counts. */
const mergeDays = (left, right, nested) => {
  const out = { ...left }
  for (const [day, counts] of Object.entries(right ?? {})) {
    const { [nested]: inner, ...plain } = counts
    const { [nested]: before, ...known } = out[day] ?? {}
    out[day] = { ...addCounts(known, plain), [nested]: addCounts({ ...before }, inner) }
  }
  return out
}
const dayList = (days) => Object.entries(isRecord(days) ? days : {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, counts]) => ({ day, ...counts }))

const emptyQueue = () => ({ v: 1, crashes: {}, counters: {}, errors: {}, logs: [], pen: [], startups: [], stalls: [], stallCounts: {}, lag: emptyLag(), startPhases: [], sync: { days: {}, conflicts: [] }, updates: { days: {} }, vault: null })

const percentile = (sorted, fraction) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]

const buildStalls = (queue) => {
  const stalls = Array.isArray(queue.stalls) ? queue.stalls : []
  const lag = queue.lag && typeof queue.lag === 'object' ? queue.lag : { maxMs: 0, p95Ms: 0 }
  const lagMax = clampNumber(Number(lag.maxMs), 600_000)
  const paused = countOf(lag.paused)
  if (!stalls.length && lagMax < STALL_LAG_MIN_MS && !paused) return null
  const sorted = stalls.map((entry) => entry.ms).sort((a, b) => a - b)
  // The list is capped (longest and percentile come from it); the counts go on.
  const byPhase = Object.fromEntries(STALL_PHASES.map((phase) => [phase, Math.max(countOf(queue.stallCounts?.[phase]), stalls.filter((entry) => entry.phase === phase).length)]))
  return {
    count: Object.values(byPhase).reduce((sum, count) => sum + count, 0),
    maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
    p95Ms: sorted.length ? percentile(sorted, 0.95) : 0,
    byPhase,
    // Freezes of the main process without sleep: by length, by what had just begun, and how many pauses were left out.
    mainLag: { maxMs: lagMax, p95Ms: clampNumber(Number(lag.p95Ms), 600_000), lengths: countWords(lag.lengths, LAG_BUCKETS), ops: countWords(lag.ops, LAG_WORDS), paused },
  }
}

const buildPerf = (queue, memory) => {
  const out = {}
  const stalls = buildStalls(queue)
  if (stalls) out.stalls = stalls
  const startups = [...queue.startups].sort((a, b) => a - b)
  if (startups.length) out.startup = { sessions: startups.length, medianMs: percentile(startups, 0.5), maxMs: startups[startups.length - 1] }
  const phases = (Array.isArray(queue.startPhases) ? queue.startPhases : []).map((entry) => ({ kind: START_KINDS.includes(entry?.kind) ? entry.kind : 'usual', ...cleanStartPhases(entry) }))
  if (out.startup && phases.length) {
    // Where the time goes: the median of each phase, and the slowest start of all as it was.
    const median = {}
    for (const phase of START_PHASES) {
      const values = phases.map((entry) => entry[phase]).filter((value) => value !== undefined).sort((a, b) => a - b)
      if (values.length) median[phase] = percentile(values, 0.5)
    }
    out.startup.phases = median
    out.startup.slowest = phases.reduce((worst, entry) => ((entry.shell ?? 0) > (worst.shell ?? 0) ? entry : worst))
  }
  const pen = [...queue.pen].sort((a, b) => a - b)
  if (pen.length >= 10) out.penLatency = { samples: pen.length, p50: percentile(pen, 0.5), p90: percentile(pen, 0.9), p99: percentile(pen, 0.99), max: pen[pen.length - 1] }
  if (memory) out.memory = memory
  return out
}

const bucketOf = (value, edges) => {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) return 0
  let result = 0
  for (const edge of edges) if (number >= edge) result = edge
  return result
}
const NOTE_EDGES = [0, 1, 10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000]
const MB_EDGES = [0, 1, 10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 50000]

/** Keeps a valid appVersion on a queued entry and drops anything else (old queues have none). */
const withEntryVersion = (entry) => {
  if (typeof entry.appVersion !== 'string' || !APP_VERSION.test(entry.appVersion)) delete entry.appVersion
  return entry
}

/**
 * The exact JSON that leaves the device. Each block exists only when its category is on and has data;
 * with nothing to say there is no payload at all.
 */
const buildBatch = ({ queue, policy, installId, app, now, includeRoutine = true, memory }) => {
  if (!INSTALL_ID.test(installId || '')) return null
  const payload = {
    schemaVersion: SCHEMA,
    kind: 'batch',
    installId,
    sentAt: Math.round(now / 60_000) * 60_000,
    app: { version: String(app?.version ?? '').slice(0, 40), platform: String(app?.platform ?? '').slice(0, 24), arch: String(app?.arch ?? '').slice(0, 16), language: String(app?.language ?? '').slice(0, 8) },
  }
  if (policy.crashes && Object.keys(queue.crashes).length) payload.crashes = Object.values(queue.crashes).map((entry) => withEntryVersion({ ...entry }))
  if (includeRoutine) {
    if (policy.usage || policy.errors) {
      const usage = { counters: {}, errors: {}, vault: { notes: 0, sizeMb: 0 } }
      if (policy.usage) {
        usage.counters = { ...queue.counters }
        if (queue.vault) usage.vault = { notes: bucketOf(queue.vault.notes, NOTE_EDGES), sizeMb: bucketOf(queue.vault.bytes / (1024 * 1024), MB_EDGES) }
      }
      if (policy.errors) usage.errors = { ...queue.errors }
      if (Object.keys(usage.counters).length || Object.keys(usage.errors).length || (policy.usage && queue.vault)) payload.usage = usage
    }
    if (policy.errors && queue.logs.length) payload.logs = queue.logs.slice(-MAX_LOGS).map((entry) => withEntryVersion({ ...entry }))
    if (policy.errors) {
      const sync = { days: cleanSyncDays(dayList(queue.sync?.days)), conflicts: (queue.sync?.conflicts ?? []).slice(-MAX_CONFLICT_ENTRIES).flatMap((entry) => {
        const clean = cleanConflict(entry)
        return clean ? [withEntryVersion({ ...clean, appVersion: entry.appVersion })] : []
      }) }
      if (sync.days.length || sync.conflicts.length) payload.sync = sync
      const updates = { days: cleanUpdateDays(dayList(queue.updates?.days)) }
      if (updates.days.length) payload.updates = updates
    }
    if (policy.perf) {
      const perf = buildPerf(queue, memory)
      if (perf.startup || perf.penLatency || perf.stalls) payload.perf = perf
    }
  }
  if (!payload.crashes && !payload.usage && !payload.logs && !payload.perf) {
    if (!payload.sync && !payload.updates) return null
    // A server that does not know these two blocks yet would refuse a batch with nothing else in it.
    payload.logs = []
  }
  return payload
}

const hasRoutineData = (queue, policy) => (
  (policy.usage && (Object.keys(queue.counters).length > 0 || queue.vault))
  || (policy.errors && (Object.keys(queue.errors).length > 0 || queue.logs.length > 0 || Object.keys(queue.sync?.days ?? {}).length > 0 || Object.keys(queue.updates?.days ?? {}).length > 0))
  || (policy.perf && (queue.startups.length > 0 || queue.pen.length >= 10 || (queue.stalls?.length ?? 0) > 0 || (queue.lag?.maxMs ?? 0) >= STALL_LAG_MIN_MS))
)

// ---------------------------------------------------------------- service

/**
 * options: { dir, getSettings(), appInfo(), appRoots, now(), post(url, body, headers, signal) -> Promise<{status}>,
 *            isOnline(), isIdle(), memory() -> {...}|null, setTimer(fn, ms) -> handle, clearTimer(handle) }
 */
const createDiagnosticsService = (options) => {
  const dir = options.dir
  const now = options.now ?? (() => Date.now())
  const setTimer = options.setTimer ?? ((fn, ms) => { const handle = setTimeout(fn, ms); handle.unref?.(); return handle })
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle))
  const queuePath = path.join(dir, 'diagnostics-queue.json')
  const statePath = path.join(dir, 'diagnostics-state.json')

  /** An automated run collects (so it can be checked) but never sends. */
  const testRun = options.testRun === true
  let policy = policyFromSettings(options.getSettings?.())
  /** Until the notice is answered everything only collects on this device. */
  let answered = mayReport(options.getSettings?.())
  let queue = null
  let state = null
  let generation = 0
  let sendTimer = null
  let persistTimer = null
  let inflight = null
  let lastAttemptAt = 0

  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
  const writeJson = (file, value) => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
      fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
      fs.renameSync(temporary, file)
    } catch { /* diagnostics must never throw into the app */ }
  }
  const loadState = () => {
    if (state) return state
    const saved = readJson(statePath)
    state = { installId: INSTALL_ID.test(saved?.installId ?? '') ? saved.installId : '', lastSentAt: Number.isFinite(saved?.lastSentAt) ? saved.lastSentAt : 0, firstSeenAt: Number.isFinite(saved?.firstSeenAt) ? saved.firstSeenAt : now(), ...(Number.isFinite(saved?.bootedAt) ? { bootedAt: saved.bootedAt } : {}), ...(typeof saved?.version === 'string' ? { version: saved.version.slice(0, 40) } : {}) }
    return state
  }
  const saveState = () => writeJson(statePath, state)
  // Main-process event-loop delay (a blocked main process freezes the window too), without sleep: see main-lag.cjs.
  // Runs while the performance switch or the journal on this device (audit/host.cjs) wants it. Only with the switch does
  // anything reach the queue that is sent.
  // The histogram wakes the process once per step, also while it is idle. A block is measured up to one step too long,
  // never too short, so both steps find every freeze from 500 ms on. The journal alone gets the longer one; at 400 ms
  // some would be missed.
  const LAG_STEP_MS = { perf: 100, journal: 250 }
  let lag = null
  let journalWantsLag = false
  const lagMonitor = () => {
    const on = policy.perf || journalWantsLag
    if (on && !lag) {
      lag = createLagMonitor({
        histogram: () => {
          const resolution = policy.perf ? LAG_STEP_MS.perf : LAG_STEP_MS.journal
          if (options.lagHistogram) return options.lagHistogram(resolution)
          const histogram = require('node:perf_hooks').monitorEventLoopDelay({ resolution })
          histogram.enable()
          return histogram
        },
        ...(policy.perf ? {} : { gapMs: LAG_STEP_MS.journal }),
        visible: options.isVisible,
        ...options.lagClocks,
        onLag: ({ ms, op }) => {
          options.onFreeze?.(ms, op)
          if (!policy.perf) return
          const data = loadQueue()
          data.lag = mergeLag(data.lag, { maxMs: ms, p95Ms: 0, lengths: { [lagBucket(ms)]: 1 }, ops: { [op]: 1 }, paused: 0 })
          persistLater()
        },
        onPaused: () => { if (!policy.perf) return; const data = loadQueue(); data.lag = mergeLag(data.lag, { ...emptyLag(), paused: 1 }) },
        // The computer slept after all. The longest freeze seen before is not known any more, so it starts again.
        onRetract: (events) => {
          options.onNoFreeze?.(events)
          if (!policy.perf) return
          const data = loadQueue()
          const kept = mergeLag(data.lag, emptyLag())
          for (const { ms, op } of events) {
            kept.lengths[lagBucket(ms)] = Math.max(0, (kept.lengths[lagBucket(ms)] ?? 0) - 1)
            kept.ops[op] = Math.max(0, (kept.ops[op] ?? 0) - 1)
            if (ms >= kept.maxMs) kept.maxMs = 0
          }
          data.lag = kept
        },
      })
      lag.start()
    } else if (!on && lag) { lag.stop(); lag = null }
  }
  const foldLag = (data) => {
    const p95Ms = lag?.takeP95() ?? 0
    if (p95Ms) data.lag = mergeLag(data.lag, { ...emptyLag(), p95Ms })
  }

  const loadQueue = () => {
    if (queue) return queue
    const saved = readJson(queuePath)
    queue = saved?.v === 1 ? { ...emptyQueue(), ...saved } : emptyQueue()
    return queue
  }
  const persistNow = () => {
    if (persistTimer) { clearTimer(persistTimer); persistTimer = null }
    if (!queue || !policy.any) return
    if (policy.perf) foldLag(queue)
    const text = JSON.stringify(queue)
    if (text.length > MAX_QUEUE_BYTES) { queue.logs = queue.logs.slice(-10); queue.pen = queue.pen.slice(-200) }
    writeJson(queuePath, queue)
  }
  const persistLater = () => {
    if (persistTimer || !policy.any) return
    persistTimer = setTimer(() => { persistTimer = null; persistNow() }, PERSIST_DELAY_MS)
  }

  const installId = () => {
    const current = loadState()
    if (!current.installId) { current.installId = randomBytes(16).toString('hex'); saveState() }
    return current.installId
  }

  /** Stops everything and deletes whatever was collected. */
  const wipe = () => {
    generation += 1
    if (sendTimer) { clearTimer(sendTimer); sendTimer = null }
    if (persistTimer) { clearTimer(persistTimer); persistTimer = null }
    try { inflight?.abort() } catch { /* already finished */ }
    inflight = null
    queue = emptyQueue()
    try { fs.rmSync(queuePath, { force: true }) } catch { /* nothing to delete */ }
  }

  const memory = () => { try { return options.memory?.() ?? null } catch { return null } }

  const dueState = (at = now()) => {
    const current = loadState()
    const data = loadQueue()
    const since = at - (current.lastSentAt || 0)
    const routine = hasRoutineData(data, policy) && (current.lastSentAt <= 0 || since >= DAY_MS || current.lastSentAt > at + 60_000)
    const crash = policy.crashes && Object.keys(data.crashes).length > 0 && (since >= CRASH_MIN_INTERVAL_MS || current.lastSentAt > at + 60_000)
    return { routine, crash, due: routine || crash, forced: at - (current.lastSentAt || current.firstSeenAt) >= FORCE_SEND_AFTER_MS }
  }

  const schedule = () => {
    if (testRun || !answered || !policy.any || sendTimer || inflight) return
    if (!dueState().due) return
    sendTimer = setTimer(() => { sendTimer = null; void send().catch(() => undefined) }, SEND_DELAY_MS)
  }

  /** One batch: gzipped, only when something is due, the machine is idle and online. Never throws. */
  const send = async ({ ignoreIdle = false } = {}) => {
    if (testRun) return { sent: false, reason: 'test-run' }
    if (!policy.any || inflight) return { sent: false, reason: policy.any ? 'busy' : 'off' }
    if (!answered) return { sent: false, reason: 'notice' }
    const at = now()
    const due = dueState(at)
    if (!due.due) return { sent: false, reason: 'not-due' }
    if (at - lastAttemptAt < RETRY_COOLDOWN_MS && lastAttemptAt > 0) return { sent: false, reason: 'cooldown' }
    if (!(options.isOnline?.() ?? true)) return { sent: false, reason: 'offline' }
    if (!ignoreIdle && !due.forced && !(options.isIdle?.() ?? true)) return { sent: false, reason: 'busy-user' }
    const taken = loadQueue()
    if (policy.perf) foldLag(taken)
    const payload = buildBatch({ queue: taken, policy, installId: installId(), app: options.appInfo?.() ?? {}, now: at, includeRoutine: due.routine, memory: memory() })
    if (!payload) return { sent: false, reason: 'empty' }
    const body = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 })
    if (body.length > MAX_BODY_BYTES) { queue = emptyQueue(); return { sent: false, reason: 'too-large' } }
    lastAttemptAt = at
    const startedGeneration = generation
    const controller = new AbortController()
    inflight = controller
    // What went into this payload leaves the live queue now; a retryable failure puts it back.
    const sentCrashes = payload.crashes ? taken.crashes : {}
    if (payload.crashes) taken.crashes = {}
    const routineTaken = due.routine ? { counters: taken.counters, errors: taken.errors, logs: taken.logs, pen: taken.pen, startups: taken.startups, stalls: taken.stalls, stallCounts: taken.stallCounts, lag: taken.lag, startPhases: taken.startPhases, sync: taken.sync, updates: taken.updates, vault: taken.vault } : null
    if (routineTaken) Object.assign(taken, { counters: {}, errors: {}, logs: [], pen: [], startups: [], stalls: [], stallCounts: {}, lag: emptyLag(), startPhases: [], sync: { days: {}, conflicts: [] }, updates: { days: {} }, vault: null })
    try {
      const response = await options.post(ENDPOINT, body, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, controller.signal)
      if (generation !== startedGeneration) return { sent: false, reason: 'off' }
      const status = Number(response?.status) || 0
      if (status >= 200 && status < 300) {
        loadState().lastSentAt = at
        saveState()
        persistNow()
        return { sent: true }
      }
      // A rejected payload (4xx other than rate limiting) is dropped; the server would refuse it again.
      if (status >= 400 && status < 500 && status !== 429) { persistNow(); return { sent: false, reason: `rejected-${status}` } }
      throw new Error(`status ${status}`)
    } catch {
      if (generation === startedGeneration) {
        // Put the unsent data back in front of whatever was collected meanwhile.
        const merged = loadQueue()
        merged.crashes = { ...sentCrashes, ...merged.crashes }
        if (routineTaken) {
          for (const [name, count] of Object.entries(routineTaken.counters)) merged.counters[name] = (merged.counters[name] ?? 0) + count
          for (const [key, count] of Object.entries(routineTaken.errors)) merged.errors[key] = (merged.errors[key] ?? 0) + count
          merged.logs = [...routineTaken.logs, ...merged.logs].slice(-MAX_LOGS)
          merged.pen = [...routineTaken.pen, ...merged.pen].slice(-MAX_PEN_SAMPLES)
          merged.startups = [...routineTaken.startups, ...merged.startups].slice(-MAX_STARTUPS)
          merged.stalls = [...(routineTaken.stalls ?? []), ...(merged.stalls ?? [])].slice(-MAX_STALLS)
          merged.stallCounts = addCounts({ ...routineTaken.stallCounts }, merged.stallCounts)
          merged.lag = mergeLag(routineTaken.lag, merged.lag)
          merged.startPhases = [...(routineTaken.startPhases ?? []), ...(merged.startPhases ?? [])].slice(-MAX_STARTUPS)
          merged.sync = { days: mergeDays(routineTaken.sync?.days, merged.sync?.days, 'errors'), conflicts: [...(routineTaken.sync?.conflicts ?? []), ...(merged.sync?.conflicts ?? [])].slice(-MAX_CONFLICT_ENTRIES) }
          merged.updates = { days: mergeDays(routineTaken.updates?.days, merged.updates?.days, 'failed') }
          merged.vault = merged.vault ?? routineTaken.vault
        }
        persistLater()
      }
      return { sent: false, reason: generation === startedGeneration ? 'failed' : 'off' }
    } finally {
      if (inflight === controller) inflight = null
    }
  }

  const touch = (immediate = false) => {
    if (immediate) persistNow(); else persistLater()
    schedule()
  }

  /** The running app version, stamped on every entry when it happens: it may be sent after an update. */
  const entryVersion = () => {
    const version = String(options.appInfo?.()?.version ?? '').slice(0, 40)
    return APP_VERSION.test(version) ? { appVersion: version } : {}
  }

  const addCrash = (rawEntry) => {
    if (!policy.crashes) return
    const entry = { ...rawEntry, ...entryVersion() }
    const data = loadQueue()
    recentGone = recentGone.filter((item) => now() - item.at < SESSION_END_LOOKBACK_MS)
    const key = `${entry.appVersion ?? ''}|${entry.type}|${entry.process}|${entry.class}|${entry.code}|${entry.reason}|${entry.hash}`
    const known = data.crashes[key]
    if (known) { known.count = Math.min(1_000_000, known.count + 1); known.lastAt = Math.round(now() / 60_000) * 60_000 }
    else if (Object.keys(data.crashes).length < MAX_CRASH_KEYS) data.crashes[key] = { ...entry, count: 1, lastAt: Math.round(now() / 60_000) * 60_000 }
    if (entry.type === 'render-process-gone' || entry.type === 'child-process-gone') recentGone.push({ key, at: now() })
    touch(true)
  }

  // ---- end of the OS session: helpers are ended by the system, that is no crash ----
  let recentGone = []
  let sessionEndUntil = 0
  const noteSessionEnd = () => {
    const at = now()
    sessionEndUntil = at + SESSION_END_WINDOW_MS
    const early = recentGone.filter((item) => at - item.at < SESSION_END_LOOKBACK_MS)
    recentGone = []
    if (!early.length) return
    const data = loadQueue()
    for (const { key } of early) {
      const known = data.crashes[key]
      if (!known) continue
      known.count -= 1
      if (known.count <= 0) delete data.crashes[key]
    }
    persistNow()
  }

  const today = () => new Date(now()).toISOString().slice(0, 10)
  /** The counts of today in `block` (sync or updates); days beyond the limit go, oldest first. */
  const dayCounts = (block, nested) => {
    const day = today()
    block.days[day] ??= { [nested]: {} }
    for (const old of Object.keys(block.days).sort().slice(0, -MAX_DAYS)) delete block.days[old]
    return block.days[day]
  }
  const bump = (counts, word) => { counts[word] = Math.min(1_000_000, (counts[word] ?? 0) + 1) }
  let lastStart = null

  return {
    testRun,
    paths: { queuePath, statePath },
    /** Called with the saved settings after every load and save; turning everything off deletes the queue. */
    applySettings(settings) {
      const before = policy
      const next = policyFromSettings(settings)
      answered = mayReport(settings)
      // What was measured for the journal alone is not sent: the journal gets it now, the switch starts from nothing.
      // Turned off, the journal goes on in its own step.
      if (next.perf !== before.perf && lag) { lag.look(); lag.stop(); lag = null }
      policy = next
      if (!policy.any) { if (before.any || fs.existsSync(queuePath)) wipe(); lagMonitor(); return }
      if (!policy.crashes && queue) queue.crashes = {}
      if (!policy.usage && queue) { queue.counters = {}; queue.vault = null }
      if (!policy.errors && queue) { queue.errors = {}; queue.logs = []; queue.sync = { days: {}, conflicts: [] }; queue.updates = { days: {} } }
      if (!policy.perf && queue) { queue.pen = []; queue.startups = []; queue.stalls = []; queue.stallCounts = {}; queue.lag = emptyLag(); queue.startPhases = [] }
      lagMonitor()
      schedule()
    },
    policy: () => policy,
    /** type: uncaughtException | unhandledRejection (main process). */
    recordMainException(type, error) {
      if (!policy.crashes || !CRASH_TYPES.includes(type)) return
      addCrash({ type, process: 'main', reason: '', exitCode: 0, ...describeMainError(error, { appRoots: options.appRoots }) })
    },
    recordProcessGone(type, details) {
      if (!policy.crashes || !['render-process-gone', 'child-process-gone'].includes(type)) return
      // Chromium kills its helpers (SIGTERM) while the app quits; received logs showed this as a "crash" in every batch.
      if (options.isQuitting?.() || now() < sessionEndUntil) return
      if (Number(details?.exitCode) === WINDOWS_SESSION_END_EXIT) { noteSessionEnd(); return }
      const reason = GONE_REASONS.includes(details?.reason) ? details.reason : 'abnormal-exit'
      if (reason === 'clean-exit') return
      const childType = CHILD_TYPES.includes(details?.type) ? details.type : 'Unknown'
      const entry = { type, process: type === 'render-process-gone' ? 'renderer' : childType, class: 'Error', code: '', reason, exitCode: clampNumber(Number(details?.exitCode), 0xffffffff), frames: [] }
      addCrash({ ...entry, hash: hashText(`${type}|${entry.process}|${reason}|${entry.exitCode}`) })
    },
    /** Events from the renderer; every field is re-validated here. */
    recordRenderer(event) {
      if (!event || typeof event !== 'object' || !policy.any) return
      const data = loadQueue()
      switch (event.k) {
        case 'crash': {
          if (!policy.crashes || !['renderer-error', 'renderer-rejection'].includes(event.type) || !ERROR_CLASSES.includes(event.class) || !ERROR_HASH.test(event.hash ?? '')) return
          const msg = cleanMessage(event.msg)
          addCrash({ type: event.type, process: 'renderer', class: event.class, code: ERROR_CODE.test(event.code ?? '') ? event.code : '', reason: '', exitCode: 0, ...(msg ? { msg } : {}), frames: cleanFrames(event.frames, BUNDLE_FILE, RENDERER_MAX_FRAMES), hash: event.hash })
          return
        }
        case 'error': {
          if (!policy.errors || !ERROR_CLASSES.includes(event.class) || !ERROR_HASH.test(event.hash ?? '')) return
          const code = ERROR_CODE.test(event.code ?? '') ? event.code : ''
          const key = `${event.class}|${code}|${event.hash}`
          if (ERROR_KEY.test(key) && (data.errors[key] || Object.keys(data.errors).length < MAX_ERROR_KEYS)) data.errors[key] = Math.min(1_000_000, (data.errors[key] ?? 0) + 1)
          const msg = cleanMessage(event.msg)
          const template = ERROR_HASH.test(event.template ?? '') ? { template: event.template } : {}
          data.logs = [...data.logs, { at: Math.round(now() / 1000) * 1000, ...entryVersion(), class: event.class, code, ...(msg ? { msg } : {}), ...template, frames: cleanFrames(event.frames, BUNDLE_FILE, RENDERER_MAX_FRAMES), hash: event.hash }].slice(-MAX_LOGS)
          break
        }
        case 'feature': {
          if (!policy.usage || typeof event.name !== 'string' || !COUNTER_NAME.test(event.name)) return
          if (!data.counters[event.name] && Object.keys(data.counters).length >= MAX_COUNTERS) return
          data.counters[event.name] = Math.min(1_000_000, (data.counters[event.name] ?? 0) + 1)
          break
        }
        case 'pen': {
          if (!policy.perf || !Array.isArray(event.samples)) return
          for (const value of event.samples.slice(0, 500)) {
            if (Number.isFinite(value) && value >= 0 && value < 10_000) data.pen.push(Math.round(value * 10) / 10)
          }
          if (data.pen.length > MAX_PEN_SAMPLES) data.pen = data.pen.slice(-MAX_PEN_SAMPLES)
          break
        }
        case 'stall': {
          if (!policy.perf || !STALL_PHASES.includes(event.phase) || !Number.isFinite(event.ms) || event.ms < 100 || event.ms > 600_000) return
          // A task that ran into a sleep of the computer is as long as the sleep: no freeze.
          if (lag?.slept(event.ms)) return
          data.stallCounts = { ...data.stallCounts, [event.phase]: (data.stallCounts?.[event.phase] ?? 0) + 1 }
          data.stalls = [...(data.stalls ?? []), { ms: Math.round(event.ms / 10) * 10, phase: event.phase }].slice(-MAX_STALLS)
          break
        }
        case 'sync-cycle': {
          if (!policy.errors) return
          const counts = dayCounts(data.sync, 'errors')
          const count = Math.max(1, Math.min(1000, countOf(event.count)))
          counts.cycles = Math.min(1_000_000, (counts.cycles ?? 0) + count)
          if (event.error !== undefined) addCounts(counts.errors, { [SYNC_ERROR_WORDS.includes(event.error) ? event.error : 'other']: count })
          break
        }
        case 'sync-conflict': {
          if (!policy.errors) return
          const entry = cleanConflict({ ...event, day: today() })
          if (!entry) return
          const counts = dayCounts(data.sync, 'errors')
          if (entry.outcome.startsWith('resolved-')) bump(counts, 'resolved')
          else {
            bump(counts, 'conflicts')
            if (entry.outcome === 'merged' || entry.outcome === 'newest') bump(counts, 'merged')
            if (entry.outcome === 'copy') bump(counts, 'copies')
          }
          // Beyond the daily limit only the counts go on.
          if (data.sync.conflicts.filter((item) => item.day === entry.day).length >= CONFLICTS_PER_DAY) bump(counts, 'omitted')
          else data.sync.conflicts = [...data.sync.conflicts, { ...entry, ...entryVersion() }].slice(-MAX_CONFLICT_ENTRIES)
          break
        }
        case 'vault': {
          if (!policy.usage) return
          data.vault = { notes: clampNumber(Number(event.notes), 10_000_000), bytes: clampNumber(Number(event.bytes), 1e15) }
          break
        }
        default: return
      }
      touch()
    },
    /** outcome: 'downloaded' | 'installed' | 'failed' (with a reason from the fixed list). */
    recordUpdate(outcome, reason = '') {
      if (!policy.errors || !(outcome === 'failed' || UPDATE_COUNTS.includes(outcome))) return
      const counts = dayCounts(loadQueue().updates, 'failed')
      if (outcome === 'failed') bump(counts.failed, UPDATE_FAILURE_WORDS.includes(reason) ? reason : 'unknown')
      else bump(counts, outcome)
      touch()
    },
    /** The system ends the session (logout, shutdown, restart): helpers that go now were ended, not crashed. */
    noteSessionEnd,
    /** The journal on this device records freezes too; nothing of that is sent. */
    watchFreezes(on) { journalWantsLag = on === true; lagMonitor() },
    suspend: () => lag?.suspend(),
    resume: () => lag?.resume(),
    /** The main process is about to run this IPC channel (or one of the fixed words). */
    enter: (name) => lag?.enter(name.startsWith('fanotes:') ? lagOpOf(name) : name),
    /**
     * Which kind of start this is: the first since the computer booted, the first of this version, or a usual one.
     * Boot time and version stay on this device.
     */
    startKind(bootedAt, version) {
      const current = loadState()
      const kind = current.version && current.version !== version ? 'update' : Math.abs((current.bootedAt ?? 0) - bootedAt) > 5 * 60_000 ? 'boot' : 'usual'
      current.bootedAt = bootedAt
      current.version = version
      saveState()
      return kind
    },
    /** A phase that ends after the shell was ready (the vault list): added to the start already recorded. */
    startPhase(phase, ms) {
      if (lastStart && START_PHASES.includes(phase) && lastStart[phase] === undefined) lastStart[phase] = Math.round(ms / 10) * 10
    },
    /** `phases`: ms since the program began, see START_PHASES. */
    recordStartup(ms, phases = {}, kind = 'usual') {
      if (!policy.perf) return
      const value = clampNumber(ms, 600_000)
      if (!value) return
      const data = loadQueue()
      lastStart = { kind, ...Object.fromEntries(Object.entries({ ...cleanStartPhases(phases), shell: value }).map(([phase, at]) => [phase, Math.round(at / 10) * 10])) }
      data.startPhases = [...(data.startPhases ?? []), lastStart].slice(-MAX_STARTUPS)
      data.startups = [...data.startups, Math.round(value / 50) * 50].slice(-MAX_STARTUPS)
      touch()
    },
    /** Quit path: write the queue once; no network. */
    flush: persistNow,
    schedule,
    send,
    dueState,
    /** The JSON that would be sent now with every category assumed on (for the in-app preview). */
    preview() {
      const all = { any: true, crashes: true, errors: true, perf: true, usage: true }
      const data = policy.any ? loadQueue() : emptyQueue()
      return buildBatch({ queue: data, policy: all, installId: installId(), app: options.appInfo?.() ?? {}, now: now(), memory: memory() })
    },
    status() {
      const current = loadState()
      return { installId: current.installId || installId(), lastSentAt: current.lastSentAt || 0, testRun, ...policy }
    },
    resetInstallId() {
      const current = loadState()
      current.installId = randomBytes(16).toString('hex')
      current.lastSentAt = 0
      saveState()
      return current.installId
    },
    async deleteRemote(del) {
      const id = installId()
      let ok = testRun
      if (testRun) del = async () => ({ status: 200 })
      try { const status = Number((await del(`${ENDPOINT}/${id}`))?.status) || 0; ok = status >= 200 && status < 300 } catch { ok = false }
      wipe()
      loadState().lastSentAt = 0
      if (ok) this.resetInstallId(); else saveState()
      return ok
    },
    wipe,
  }
}

module.exports = {
  ENDPOINT,
  SETTINGS_VERSION,
  DIAGNOSTICS_SETTING_DEFAULTS,
  migrateDiagnosticsSettings,
  diagnosticsAfterUnreadableConfig,
  keepDiagnosticsVersion,
  policyFromSettings,
  mayReport,
  scrubStack,
  describeMainError,
  safeErrorMessage,
  ERROR_CLASSES,
  buildBatch,
  hashText,
  isTestRun,
  TEST_RUN_ENV,
  CONFLICT_WORDS,
  SYNC_ERROR_WORDS,
  UPDATE_FAILURE_WORDS,
  LAG_WORDS,
  START_PHASES,
  cleanConflict,
  createDiagnosticsService,
  IDLE_SECONDS,
}
