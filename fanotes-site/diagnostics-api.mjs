// "Send data" from the apps: crash reports, error diagnostics, performance stats and anonymous usage
// counters, keyed by a random install id (never an account). One JSONL file per day. No IP address, user
// agent or other request metadata is stored; the in-memory rate limiter keys on a salted hash of the address.
//   POST   /api/v1/diagnostics            store one payload (JSON, or gzip with Content-Encoding: gzip)
//   DELETE /api/v1/diagnostics/<install>  delete everything stored for an install id
import { promises as fs } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { isIP } from 'node:net'
import { join, resolve } from 'node:path'
import { publicFailure } from './public-error.mjs'
import { writeFileAtomic } from './atomic-file.mjs'

export const DIAGNOSTICS_MAX_BODY_BYTES = 64 * 1024
/** A gzip body may inflate to at most this much (bomb guard). */
export const DIAGNOSTICS_MAX_INFLATED_BYTES = 192 * 1024
const gunzipAsync = promisify(gunzip)
export const DIAGNOSTICS_RETENTION_DAYS = 90
export const DIAGNOSTICS_PER_INSTALL_PER_DAY = 12
export const DIAGNOSTICS_PER_IP_PER_HOUR = 60
export const DIAGNOSTICS_MAX_DIR_BYTES = 1024 ** 3
const INSTALL_ID = /^[0-9a-f]{32}$/u
const ERROR_CLASSES = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'DOMException', 'AbortError', 'NetworkError', 'QuotaExceededError', 'NotFoundError', 'SecurityError', 'NotAllowedError', 'InvalidStateError', 'DataError', 'OperationError']
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,39}$/u
const ERROR_HASH = /^[0-9a-f]{12}$/u
// The app version an entry happened in (queued entries can be sent after an update); optional.
const APP_VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/u
const entryVersion = (value) => (typeof value === 'string' && APP_VERSION.test(value) ? { appVersion: value } : {})
const ERROR_KEY = /^[A-Za-z]{2,24}\|[A-Z0-9_]{0,40}\|[0-9a-f]{12}$/u
const BUNDLE_FILE = /^[A-Za-z0-9_]{1,40}-[A-Za-z0-9_-]{6,12}\.m?js$/u
// Android frames: a class of the app itself (ch.fasrv.fanotes...), never a framework or library.
const MAIN_FILE = /^[A-Za-z0-9_.-]{1,60}\.(?:c|m)?js$/u
const FUNCTION_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,60}(?:\.[A-Za-z_$][A-Za-z0-9_$]{0,60}){0,2}$/u
const CRASH_TYPES = ['uncaughtException', 'unhandledRejection', 'render-process-gone', 'child-process-gone', 'renderer-error', 'renderer-rejection']
const CRASH_PROCESSES = ['main', 'renderer', 'Utility', 'Zygote', 'Sandbox helper', 'GPU', 'Pepper Plugin', 'Pepper Plugin Broker', 'Unknown']
const GPU_STATUS_WORDS = ['enabled', 'enabled_on', 'enabled_force', 'enabled_force_on', 'enabled_readback', 'disabled_software', 'disabled_off', 'disabled_off_ok', 'unavailable_software', 'unavailable_off', 'unavailable_off_ok']
const GPU_OZONE_WORDS = ['x11', 'wayland', 'headless', 'drm', 'other', 'none']
const GONE_REASONS = ['', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction']
const APP_FRAME = /^ch\.fasrv\.fanotes(?:\.[A-Za-z_][A-Za-z0-9_]{0,60}){1,6}$/u
const COUNTER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/u
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/u

// Longer free text is cut before scrubbing so a huge comment cannot hold the single-process server.
const MAX_COMMENT_INPUT = 8000
// scrub:begin (identical in fanotes/src/lib/diagnostics.mjs and fanotes-site/diagnostics-api.mjs; a check compares them)
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const SYSTEM_WORDS = new Set(['home', 'users', 'user', 'usr', 'var', 'mnt', 'media', 'srv', 'tmp', 'root', 'opt', 'etc', 'lib', 'bin'])
const QUOTES = /[„“”"«»‹›‚‘’'`´][^„“”"«»‹›‚‘’'`´\n]{0,300}[„“”"«»‹›‚‘’'`´]/gu

/**
 * Best-effort removal of anything identifying from free text: URI-decoded first,
 * then secrets, URLs, e-mail addresses, IP addresses, pairing codes, every quoted
 * segment, absolute and relative paths, file names and long tokens. Over-redacting
 * is intended. Free text is only ever sent when the user typed it into the report
 * comment; the client scrubber is the primary defence, the server repeats it.
 */
export const scrubText = (input, context = {}, max = 300) => {
  let text = typeof input === 'string' ? input : String(input ?? '')
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/(?:%[0-9a-fA-F]{2})+/gu, (run) => { try { return decodeURIComponent(run) } catch { return run } })
  }
  const dirs = [context.homeDir, context.vaultPath].filter((value) => typeof value === 'string' && value.length >= 3).sort((a, b) => b.length - a.length)
  for (const value of dirs) {
    text = text.replace(new RegExp(escapeRegExp(value.replace(/\\/gu, '/')).replace(/\//gu, '[\\\\/]'), 'giu'), '<dir>')
  }
  const words = new Set([context.userName, ...String(context.vaultPath ?? '').split(/[\\/]/u)].filter((word) => typeof word === 'string' && word.length >= 3 && !SYSTEM_WORDS.has(word.toLowerCase())))
  text = text
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gu, '<token>')
    .replace(/\b(secret|password|passwort|passwd|token|key|apikey|api[_-]key|authorization|auth|credentials?)\b[ \t]*[:=][^\n]*/giu, '$1: <redacted>')
    .replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/gu, '<token>')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{12,}\b|\bsk-[A-Za-z0-9_-]{6,}|\b(?:gh[pousr]_|github_pat_|xox[abprs]-|AIza|glpat-|npm_|pk_live_|sk_live_|rk_live_)[A-Za-z0-9_-]{6,}/gu, '<token>')
    .replace(/(?<![a-z0-9+.-])\b[a-z][a-z0-9+.-]*:\/\/[^\s)"'<>]+|\bwww\.[^\s)"'<>]+/giu, '<url>')
    .replace(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}._-]+/gu, '<email>')
    .replace(/\[[0-9a-f:.]{2,45}\](?::\d{1,5})?/giu, '<ip>')
    .replace(/(?<![\w:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])|(?<![\w:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){0,6}::[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){0,6}(?![\w:])/giu, '<ip>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/gu, '<ip>')
    .replace(/\b\d{3}[- ]\d{3}[- ]\d{3}\b/gu, '<code>')
    .replace(QUOTES, '<quoted>')
    .replace(/<dir>(?:[\\/][^\n,;<>|?*"]*)?/gu, '<path>')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\[^\s\\]+\\|\/(?:home|Users|mnt|media|srv|var|tmp|root|opt|run|Volumes)\/)[^\n,;<>|?*"]*/gu, '<path>')
    .replace(/(?<![^\s/\\<>])[^\s/\\<>]+(?:[\\/][^\s/\\<>]+)+[\\/]?|[\\/][^\s/\\<>]+[\\/]/gu, '<path>')
    .replace(/(?<![^\s<>])[^\s<>]+\.(?:md|markdown|famd|fanote|pdf|png|jpe?g|gif|webp|svg|story|json|txt|docx?|odt|mp3|wav|m4a|mp4|webm|zip|onetoc2|onepkg)\b/giu, '<file>')
    .replace(/\b[A-Fa-f0-9]{24,}\b/gu, '<hash>')
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}\b|\b[A-Za-z0-9_-]{40,}\b/gu, '<token>')
  for (const word of words) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{N}])`, 'giu'), '<name>')
  return text.replace(/\s+/gu, ' ').trim().slice(0, max)
}
// scrub:end

/**
 * A typed comment names notes with spaces ("Mein Tagebuch.fanote"): nobody can tell where such a name starts, so all
 * before the ending goes, back to a line break or a character no name can hold (a comma, a dash or an apostrophe it
 * can), and everything inside [[ ]]. The apps run the same rule before they send.
 */
const withoutNoteNames = (comment) => comment
  .replace(/\[\[[^\n]*?(?:\]\]|$)/gmu, '<name>')
  .replace(/(?<=^|[\n"?*|<>:])[^\n"?*|<>:]*\.(?:md|markdown|famd|fanote|pdf|png|jpe?g|gif|webp|svg|story|json|txt|docx?|odt|mp3|wav|m4a|mp4|webm|zip|onetoc2|onepkg)\b/gimu, ' <file>')

const int = (value, max = 1_000_000) => (Number.isFinite(value) && value >= 0 ? Math.min(max, Math.round(value)) : 0)
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')

// safe-message:begin (identical in fanotes/src/lib/diagnostics.mjs and fanotes-site/diagnostics-api.mjs; a check compares them)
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
export const safeErrorMessage = (message) => {
  const text = (typeof message === 'string' ? message : '').slice(0, 200).replace(/^Uncaught\s+/u, '').replace(/^[A-Za-z]{2,24}Error:\s+/u, '').trim()
  return SAFE_MESSAGES.some((pattern) => pattern.test(text)) ? text : ''
}
// safe-message:end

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

// Error frames: file:line (and col, fn when sent), at most `max`. A scrubbed short message may travel with a log or crash.
const cleanFrames = (frames, allowed, max) => (Array.isArray(frames) ? frames : [])
  .filter((frame) => allowed(frame?.file ?? '') && Number.isInteger(frame.line) && frame.line >= 0 && frame.line < 10_000_000)
  .slice(0, max)
  .map((frame) => ({ file: frame.file, line: frame.line, ...(Number.isInteger(frame.col) && frame.col >= 0 && frame.col < 10_000_000 ? { col: frame.col } : {}), ...(typeof frame.fn === 'string' && FUNCTION_NAME.test(frame.fn) ? { fn: frame.fn } : {}) }))
const errorMessage = (value) => {
  const msg = safeErrorMessage(value)
  return msg ? { msg } : {}
}

const startPhases = (startup) => ({
  ...(isRecord(startup.phases) ? { phases: cleanStartPhases(startup.phases) } : {}),
  ...(isRecord(startup.slowest) ? { slowest: { kind: START_KINDS.includes(startup.slowest.kind) ? startup.slowest.kind : 'usual', ...cleanStartPhases(startup.slowest) } } : {}),
})

export const validateDiagnosticsPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Ungültige Nutzlast.' }
  if (body.schemaVersion !== 1 && body.schemaVersion !== 2) return { ok: false, error: 'Unbekannte Schemaversion.' }
  if (typeof body.installId !== 'string' || !INSTALL_ID.test(body.installId)) return { ok: false, error: 'Ungültige Installations-ID.' }
  if (body.kind !== 'daily' && body.kind !== 'report' && body.kind !== 'batch') return { ok: false, error: 'Ungültige Art.' }
  if ((body.kind === 'batch') !== (body.schemaVersion === 2)) return { ok: false, error: 'Ungültige Art.' }
  const app = body.app && typeof body.app === 'object' ? body.app : {}
  const record = {
    schemaVersion: body.schemaVersion,
    kind: body.kind,
    installId: body.installId,
    receivedAt: Date.now(),
    app: { version: text(app.version, 40), platform: text(app.platform, 24), arch: text(app.arch, 16), language: text(app.language, 8) },
  }
  if (body.usage !== undefined) {
    const usage = body.usage
    if (!usage || typeof usage !== 'object') return { ok: false, error: 'Ungültige Nutzungsdaten.' }
    const counters = {}
    for (const [name, count] of Object.entries(usage.counters && typeof usage.counters === 'object' ? usage.counters : {}).slice(0, 120)) {
      if (COUNTER_NAME.test(name) && Number.isFinite(count) && count > 0) counters[name] = int(count)
    }
    const errors = {}
    for (const [key, count] of Object.entries(usage.errors && typeof usage.errors === 'object' ? usage.errors : {}).slice(0, 40)) {
      if (ERROR_KEY.test(key) && Number.isFinite(count) && count > 0) errors[key] = int(count)
    }
    record.usage = {
      counters,
      errors,
      perf: { startupMs: int(usage.perf?.startupMs, 600_000) },
      vault: { notes: int(usage.vault?.notes, 10_000_000), sizeMb: int(usage.vault?.sizeMb, 10_000_000) },
    }
  }
  if (body.logs !== undefined) {
    if (!Array.isArray(body.logs)) return { ok: false, error: 'Ungültige Protokolle.' }
    record.logs = body.logs.slice(-60).flatMap((entry) => {
      if (!ERROR_CLASSES.includes(entry?.class) || !ERROR_HASH.test(entry?.hash ?? '')) return []
      return [{
        at: int(entry.at, 4e12),
        ...entryVersion(entry.appVersion),
        class: entry.class,
        code: typeof entry.code === 'string' && ERROR_CODE.test(entry.code) ? entry.code : '',
        ...errorMessage(entry.msg),
        frames: cleanFrames(entry.frames, (file) => BUNDLE_FILE.test(file) || APP_FRAME.test(file), 8),
        hash: entry.hash,
        // Which of the app's own sentences was shown: the hash of its German source (scripts/diagnostics-report.mjs names it).
        ...(typeof entry.template === 'string' && ERROR_HASH.test(entry.template) ? { template: entry.template } : {}),
      }]
    })
  }
  if (body.crashes !== undefined) {
    if (!Array.isArray(body.crashes)) return { ok: false, error: 'Ungültige Absturzberichte.' }
    record.crashes = body.crashes.slice(0, 40).flatMap((entry) => {
      if (!CRASH_TYPES.includes(entry?.type) || !CRASH_PROCESSES.includes(entry?.process) || !ERROR_CLASSES.includes(entry?.class) || !ERROR_HASH.test(entry?.hash ?? '')) return []
      return [{
        type: entry.type,
        ...entryVersion(entry.appVersion),
        process: entry.process,
        class: entry.class,
        code: typeof entry.code === 'string' && ERROR_CODE.test(entry.code) ? entry.code : '',
        reason: GONE_REASONS.includes(entry.reason) ? entry.reason : '',
        exitCode: int(entry.exitCode, 0xffffffff),
        ...errorMessage(entry.msg),
        frames: cleanFrames(entry.frames, (file) => MAIN_FILE.test(file) || BUNDLE_FILE.test(file), entry.process === 'renderer' ? 8 : 4),
        hash: entry.hash,
        count: Math.max(1, int(entry.count, 1_000_000)),
        lastAt: int(entry.lastAt, 4e12),
      }]
    })
  }
  if (body.perf !== undefined) {
    const perf = body.perf
    if (!perf || typeof perf !== 'object' || Array.isArray(perf)) return { ok: false, error: 'Ungültige Leistungsdaten.' }
    record.perf = {}
    if (perf.startup && typeof perf.startup === 'object') record.perf.startup = { sessions: int(perf.startup.sessions, 1000), medianMs: int(perf.startup.medianMs, 600_000), maxMs: int(perf.startup.maxMs, 600_000), ...startPhases(perf.startup) }
    if (perf.penLatency && typeof perf.penLatency === 'object') record.perf.penLatency = { samples: int(perf.penLatency.samples, 100_000), p50: int(perf.penLatency.p50 * 10, 1_000_000) / 10, p90: int(perf.penLatency.p90 * 10, 1_000_000) / 10, p99: int(perf.penLatency.p99 * 10, 1_000_000) / 10, max: int(perf.penLatency.max * 10, 1_000_000) / 10 }
    // Stall statistics: fixed keys, bounded numbers, nothing else (no names, paths, text or stacks).
    if (perf.stalls && typeof perf.stalls === 'object' && !Array.isArray(perf.stalls)) {
      const stalls = perf.stalls
      const phases = stalls.byPhase && typeof stalls.byPhase === 'object' ? stalls.byPhase : {}
      const lag = stalls.mainLag && typeof stalls.mainLag === 'object' ? stalls.mainLag : {}
      record.perf.stalls = {
        count: int(stalls.count, 100_000),
        maxMs: int(stalls.maxMs, 600_000),
        p95Ms: int(stalls.p95Ms, 600_000),
        byPhase: Object.fromEntries(['sync', 'save', 'index', 'open', 'other'].map((phase) => [phase, int(phases[phase], 100_000)])),
        mainLag: { maxMs: int(lag.maxMs, 600_000), p95Ms: int(lag.p95Ms, 600_000), ...(isRecord(lag.lengths) ? { lengths: countWords(lag.lengths, LAG_BUCKETS), ops: countWords(lag.ops, LAG_WORDS), paused: countOf(lag.paused) } : {}) },
      }
    }
    if (perf.memory && typeof perf.memory === 'object') record.perf.memory = { processes: int(perf.memory.processes, 1000), totalMb: int(perf.memory.totalMb, 1_000_000), mainRssMb: int(perf.memory.mainRssMb, 1_000_000), ...(perf.memory.byType && typeof perf.memory.byType === 'object' ? { byType: Object.fromEntries(['main', 'renderer', 'gpu', 'utility', 'other'].map((kind) => [kind, int(perf.memory.byType[kind], 1_000_000)])) } : {}) }
    if (record.perf.memory && isRecord(perf.memory.gpu)) {
      // Fixed words only (see electron/gpu-status.cjs): anything else becomes "unknown".
      const word = (value, list) => (list.includes(value) ? value : 'unknown')
      const gpu = perf.memory.gpu
      record.perf.memory.gpu = { ...Object.fromEntries(['canvas2d', 'compositing', 'rasterization', 'webgl'].map((key) => [key, word(gpu[key], GPU_STATUS_WORDS)])), ozone: word(gpu.ozone, GPU_OZONE_WORDS) }
    }
  }
  // Sync and update counts (newer apps). Unknown words and keys never get through: see the sync-diag block.
  if (isRecord(body.sync)) {
    const days = cleanSyncDays(body.sync.days)
    const conflicts = (Array.isArray(body.sync.conflicts) ? body.sync.conflicts : []).slice(-MAX_CONFLICT_ENTRIES).flatMap((entry) => {
      const clean = cleanConflict(entry)
      return clean ? [{ ...clean, ...entryVersion(entry.appVersion) }] : []
    })
    if (days.length || conflicts.length) record.sync = { days, conflicts }
  }
  if (isRecord(body.updates)) {
    const days = cleanUpdateDays(body.updates.days)
    if (days.length) record.updates = { days }
  }
  if (typeof body.comment === 'string' && body.comment.trim()) record.comment = scrubText(withoutNoteNames(body.comment.slice(0, MAX_COMMENT_INPUT)), {}, 1000)
  if (!record.usage && !record.logs && !record.crashes && !record.perf && !record.sync && !record.updates) return { ok: false, error: 'Leere Nutzlast.' }
  return { ok: true, record }
}

const dayName = (ms) => new Date(ms).toISOString().slice(0, 10)

export const createDiagnosticsStore = (directory, options = {}) => {
  const root = resolve(directory)
  const now = options.now ?? (() => Date.now())
  const installWindows = new Map()
  const ipWindows = new Map()
  // Never keep an address, not even in memory: limits key on a hash with a salt that dies with the process.
  const salt = randomBytes(16)
  const hashed = (ip) => createHash('sha256').update(salt).update(String(ip)).digest('hex').slice(0, 24)
  const limit = (map, key, maximum, windowMs) => {
    const at = now()
    const current = map.get(key)
    if (!current || current.until <= at) {
      if (map.size > 20_000) map.clear()
      map.set(key, { count: 1, until: at + windowMs })
      return true
    }
    if (current.count >= maximum) return false
    current.count += 1
    return true
  }
  const maxBytes = options.maxBytes ?? (Number(process.env.FANOTES_DIAGNOSTICS_MAX_BYTES) || DIAGNOSTICS_MAX_DIR_BYTES)
  // One promise chain per day file: appends, deletes and cleanup never interleave.
  const queues = new Map()
  const serial = (name, work) => {
    const run = (queues.get(name) ?? Promise.resolve()).then(work, work)
    queues.set(name, run.catch(() => undefined))
    return run
  }
  let sizeCache = { at: 0, bytes: 0 }
  const dirBytes = async () => {
    if (now() - sizeCache.at < 30_000 && sizeCache.at > 0) return sizeCache.bytes
    let total = 0
    for (const name of await files()) total += (await fs.stat(join(root, name)).catch(() => ({ size: 0 }))).size
    sizeCache = { at: now(), bytes: total }
    return total
  }
  const files = async () => {
    try {
      return (await fs.readdir(root)).filter((name) => DAY_FILE.test(name)).sort()
    } catch {
      return []
    }
  }
  return {
    root,
    async accept(body, ip = 'unknown') {
      if (!limit(ipWindows, hashed(ip), DIAGNOSTICS_PER_IP_PER_HOUR, 3_600_000)) return { status: 429, body: { error: 'Zu viele Anfragen.' } }
      const result = validateDiagnosticsPayload(body)
      if (!result.ok) return { status: 400, body: { error: result.error } }
      result.record.receivedAt = now()
      if (!limit(installWindows, result.record.installId, DIAGNOSTICS_PER_INSTALL_PER_DAY, 86_400_000)) return { status: 429, body: { error: 'Zu viele Anfragen.' } }
      const line = `${JSON.stringify(result.record)}\n`
      if ((await dirBytes()) + line.length > maxBytes) return { status: 507, body: { error: 'Speicher voll.' } }
      await fs.mkdir(root, { recursive: true, mode: 0o700 })
      const name = `${dayName(now())}.jsonl`
      await serial(name, () => fs.appendFile(join(root, name), line, { encoding: 'utf8', mode: 0o600 }))
      sizeCache.bytes += line.length
      return { status: 202, body: { ok: true } }
    },
    async cleanup() {
      const cutoff = dayName(now() - DIAGNOSTICS_RETENTION_DAYS * 86_400_000)
      let removed = 0
      for (const name of await files()) {
        if (name.slice(0, 10) < cutoff) { await serial(name, () => fs.rm(join(root, name), { force: true })); removed += 1 }
      }
      return removed
    },
    async deleteInstall(installId) {
      if (!INSTALL_ID.test(installId)) return { status: 400, body: { error: 'Ungültige Installations-ID.' } }
      let deleted = 0
      for (const name of await files()) {
        deleted += await serial(name, async () => {
          const target = join(root, name)
          let source
          try { source = await fs.readFile(target, 'utf8') } catch { return 0 }
          const lines = source.split('\n').filter(Boolean)
          const kept = lines.filter((line) => !line.includes(`"installId":"${installId}"`))
          if (kept.length === lines.length) return 0
          if (kept.length) {
            await writeFileAtomic(target, `${kept.join('\n')}\n`)
          } else await fs.rm(target, { force: true })
          return lines.length - kept.length
        })
      }
      sizeCache.at = 0
      return { status: 200, body: { ok: true, deleted } }
    },
  }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Content-Encoding',
  'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
}
const writeJson = (response, status, value) => {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...CORS })
  response.end(body)
}
const readJson = async (request) => {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > DIAGNOSTICS_MAX_BODY_BYTES) throw Object.assign(new Error('Die Anfrage ist zu groß.'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    let raw = Buffer.concat(chunks)
    const encoding = String(request.headers?.['content-encoding'] ?? '').toLowerCase()
    if (encoding === 'gzip') raw = await gunzipAsync(raw, { maxOutputLength: DIAGNOSTICS_MAX_INFLATED_BYTES })
    else if (encoding && encoding !== 'identity') throw Object.assign(new Error('Nicht unterstützte Kodierung.'), { status: 415 })
    return raw.length ? JSON.parse(raw.toString('utf8')) : {}
  } catch (error) {
    if (error?.status) throw error
    if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw Object.assign(new Error('Die Anfrage ist zu groß.'), { status: 413 })
    throw Object.assign(new Error('Ungültiges JSON.'), { status: 400 })
  }
}
const isLoopbackAddress = (address) => {
  const value = String(address ?? '').toLowerCase().split('%')[0]
  if (value === '::1') return true
  const v4 = value.startsWith('::ffff:') ? value.slice(7) : value
  return isIP(v4) === 4 && v4.startsWith('127.')
}

/** The key one client is rate limited by: IPv4-mapped IPv6 collapses to IPv4, other IPv6 addresses share their /64. */
const addressKey = (address) => {
  const value = String(address).toLowerCase().split('%')[0]
  const kind = isIP(value)
  if (kind === 4) return value
  if (kind !== 6) return 'unknown'
  if (value.startsWith('::ffff:') && isIP(value.slice(7)) === 4) return value.slice(7)
  const [head, tail] = value.split('::')
  const headGroups = head ? head.split(':') : []
  const tailGroups = tail === undefined ? [] : tail ? tail.split(':') : []
  const groups = tail === undefined ? headGroups : [...headGroups, ...Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups]
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/u, '') || '0').join(':')}::/64`
}

/**
 * The address a request is limited by. `X-Real-IP` is honoured only when the TCP peer is this
 * machine, i.e. the nginx in front of the site, which always overwrites the header with the
 * Cloudflare-aware `$fanotes_client_ip`. Anyone reaching the process another way is limited by the
 * address they connect from, whatever they send, and a header that is not one plain IP is ignored.
 */
export const clientAddress = (request) => {
  const peer = String(request.socket?.remoteAddress ?? '')
  if (isLoopbackAddress(peer)) {
    const forwarded = request.headers?.['x-real-ip']
    if (typeof forwarded === 'string') {
      const candidate = forwarded.trim()
      if (candidate.length <= 45 && isIP(candidate.split('%')[0])) return addressKey(candidate)
    }
  }
  return addressKey(peer)
}

export const createDiagnosticsHandler = (store) => {
  let lastCleanup = 0
  return async (request, response, url) => {
    const match = /^\/api\/v1\/diagnostics(?:\/([0-9a-f]{32}))?$/u.exec(url.pathname)
    if (!match) return false
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { ...CORS, 'Access-Control-Max-Age': '600' })
      response.end()
      return true
    }
    try {
      if (Date.now() - lastCleanup > 6 * 3_600_000) { lastCleanup = Date.now(); void store.cleanup().catch(() => undefined) }
      if (request.method === 'POST' && !match[1]) {
        const result = await store.accept(await readJson(request), clientAddress(request))
        writeJson(response, result.status, result.body)
      } else if (request.method === 'DELETE' && match[1]) {
        const result = await store.deleteInstall(match[1])
        writeJson(response, result.status, result.body)
      } else {
        writeJson(response, 405, { error: 'Nicht erlaubt.' })
      }
    } catch (error) {
      const failure = publicFailure(error, 'diagnostics')
      writeJson(response, failure.status, { error: failure.message })
    }
    return true
  }
}

const defaultStore = createDiagnosticsStore(process.env.FANOTES_DIAGNOSTICS_DIR || '/var/lib/fanotes-diagnostics')
export const handleDiagnosticsRequest = createDiagnosticsHandler(defaultStore)
