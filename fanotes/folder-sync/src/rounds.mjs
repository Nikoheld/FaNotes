import fs from 'node:fs'
import path from 'node:path'

// The history of the service's rounds, for an audit (fanotes-site/scripts/site-audit.mjs folder-sync): times, counts and
// fixed words, never a name, a path or a text. It lies in the private state directory. Two files of at most 256 KB
// each. Rounds in which nothing happened are summed up, one line per hour, so the history reaches back for weeks.
// Writing it never gets in the way of the sync: whatever fails is dropped.

export const ROUNDS_FILE = 'rounds.jsonl'
export const ROUNDS_OLD = 'rounds.old.jsonl'
export const ROUNDS_MAX_BYTES = 256 * 1024

/** A state, a reason, an error code or class; anything else (a message, a path) is "other". */
const WORD = /^(?:[a-z][a-z0-9]{0,15}(?:-[a-z0-9]{1,15}){0,5}|E[A-Z0-9_]{1,30}|[A-Z][A-Za-z]{0,30}Error)$/u
const word = (value) => (value === null || value === undefined ? null : typeof value === 'string' && WORD.test(value) ? value : 'other')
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
