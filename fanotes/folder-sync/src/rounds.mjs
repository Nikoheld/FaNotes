import fs from 'node:fs'
import path from 'node:path'

// The history of the service's rounds, for an audit (fanotes-site/scripts/site-audit.mjs folder-sync): times, counts and
// fixed words, never a name, a path or a text. It lies in the private state directory. Two files of at most 256 KB
// each. Rounds in which nothing happened are summed up, one line per hour, so the history reaches back for weeks.
// Writing it never gets in the way of the sync: whatever fails is dropped.

export const ROUNDS_FILE = 'rounds.jsonl'
export const ROUNDS_OLD = 'rounds.old.jsonl'
export const ROUNDS_MAX_BYTES = 256 * 1024

/**
 * The states, reasons and errors the service knows. Anything else is "other": a pattern would let a name through that
 * looks like a word. fanotes-site/site-audit/folder.mjs reads with the same list.
 */
export const WORDS = new Set([
  'starting', 'syncing', 'ok', 'paused', 'waiting', 'attention', 'error', 'signed-out', 'stopped',
  'folder-missing', 'not-mounted', 'wrong-file-system', 'marker-missing', 'marker-mismatch', 'folder-taken-over', 'io-error', 'not-answering', 'listing-incomplete', 'not-writable', 'folder-full', 'state-full', 'state-not-writable', 'too-many-files', 'too-deep', 'session-ended', 'not-signed-in', 'folder-of-another-account', 'update-required', 'server-busy', 'offline', 'deletions-need-confirmation', 'no-room-in-account', 'server-full', 'sync-failed',
  'timeout', 'folder', 'stopping', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EACCES', 'EPERM', 'EMFILE', 'ENOMEM', 'ENOENT', 'EEXIST', 'EBUSY', 'ENOTDIR', 'ENAMETOOLONG', 'EHOSTDOWN', 'ESTALE', 'ETIMEDOUT',
  'http-401', 'http-403', 'http-404', 'http-409', 'http-413', 'http-426', 'http-429', 'http-500', 'http-502', 'http-503', 'http-507',
])
const word = (value) => (value === null || value === undefined ? null : WORDS.has(value) ? value : 'other')
const MOVED = ['uploads', 'uploadedBytes', 'downloads', 'downloadedBytes', 'deletes', 'written', 'removed']
const whole = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0)

export const createRounds = ({ stateDir, now = () => Date.now(), maxBytes = ROUNDS_MAX_BYTES }) => {
  const target = path.join(stateDir, ROUNDS_FILE)
  let quiet = null
  let conflicts = null
  let failed = null

  const write = (entry) => {
    try {
      const line = `${JSON.stringify(entry)}\n`
      const size = fs.statSync(target, { throwIfNoEntry: false })?.size ?? 0
      if (size && size + line.length > maxBytes) fs.renameSync(target, path.join(stateDir, ROUNDS_OLD))
      fs.appendFileSync(target, line, { mode: 0o600 })
    } catch { /* the sync comes first */ }
  }
  const stamp = () => new Date(now()).toISOString()
  const flush = () => {
    if (!quiet) return
    const { from, count, ms, maxMs } = quiet
    quiet = null
    write({ t: stamp(), k: 'quiet', from, rounds: count, ms, maxMs })
  }

  return {
    flush,
    /** `before`/`after`: the service's counters around the cycle. */
    round({ ms, ok, before, after, openConflicts, notSynced }) {
      const moved = Object.fromEntries(MOVED.map((key) => [key, whole(after[key] - before[key])]).filter(([, amount]) => amount))
      const same = ok && !Object.keys(moved).length && whole(openConflicts) === conflicts && whole(notSynced) === failed
      conflicts = whole(openConflicts)
      failed = whole(notSynced)
      if (same) {
        if (quiet && quiet.from.slice(0, 13) !== stamp().slice(0, 13)) flush()
        quiet ??= { from: stamp(), count: 0, ms: 0, maxMs: 0 }
        quiet.count += 1
        quiet.ms += whole(ms)
        quiet.maxMs = Math.max(quiet.maxMs, whole(ms))
        return
      }
      flush()
      write({ t: stamp(), k: 'round', ms: whole(ms), ok: Boolean(ok), ...moved, conflicts, failed })
    },
    event(kind, details = {}) {
      flush()
      const out = { t: stamp(), k: kind }
      for (const [key, value] of Object.entries(details)) out[key] = typeof value === 'number' ? whole(value) : word(value)
      write(out)
    },
  }
}
