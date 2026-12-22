// The folder sync service (fanotes/folder-sync): its status and its round log, from its private state directory. Run
// as the service's user (or root) to see it. Never opened: the sign-in, the sync state (it holds paths) and the list of
// files that are not synced (names). The status also holds a confirmation token and a process id: neither leaves.

import { ageOf, bump, count, list, object, oneOf, readonly, rows, say, versionWord } from './frame.mjs'
import { appended, below, json, parse, root } from './read.mjs'

export const DEFAULT_STATE_DIR = '/var/lib/fanotes-folder-sync'

const STATE_WORDS = ['starting', 'syncing', 'ok', 'paused', 'waiting', 'attention', 'error', 'signed-out', 'stopped']
const stateWord = oneOf(STATE_WORDS)
const REASON_WORDS = ['folder-missing', 'not-mounted', 'wrong-file-system', 'marker-missing', 'marker-mismatch', 'folder-taken-over', 'io-error', 'not-answering', 'listing-incomplete', 'not-writable', 'folder-full', 'state-full', 'state-not-writable', 'too-many-files', 'too-deep', 'session-ended', 'not-signed-in', 'folder-of-another-account', 'update-required', 'server-busy', 'offline', 'deletions-need-confirmation', 'no-room-in-account', 'server-full', 'sync-failed']
const reasonWord = oneOf(REASON_WORDS)
const notSynced = oneOf(['name', 'incomplete', 'open-elsewhere', 'link', 'no-room', 'too-large', 'damaged', 'unreadable', 'refused'])
const phase = oneOf(['scan', 'upload', 'download', 'merge', 'delete', 'check'])
const ERROR_WORDS = ['offline', 'timeout', 'folder', 'stopping', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EACCES', 'EPERM', 'EMFILE', 'ENOMEM', 'ENOENT', 'EEXIST', 'EBUSY', 'ENOTDIR', 'ENAMETOOLONG', 'EHOSTDOWN', 'ESTALE', 'ETIMEDOUT', 'http-401', 'http-403', 'http-404', 'http-409', 'http-413', 'http-426', 'http-429', 'http-500', 'http-502', 'http-503', 'http-507', 'io-error', 'not-answering', 'not-writable', 'folder-full', 'state-full', 'state-not-writable']
// The service also names a trouble with the folder as its error.
const errorWord = oneOf([...new Set([...ERROR_WORDS, ...REASON_WORDS])])
/** Every word the round log may hold; rounds.mjs of the folder sync has the same. */
export const ROUND_WORDS = [...new Set([...STATE_WORDS, ...REASON_WORDS, ...ERROR_WORDS])]
const kind = oneOf(['round', 'quiet', 'state', 'start', 'converted', 'conversion-failed', 'turn-failed'])
const MOVED = ['uploads', 'uploadedBytes', 'downloads', 'downloadedBytes', 'deletes', 'written', 'removed']
say('signed-in', 'signed-out', 'unknown')

const reasonOrNull = (value) => (value === null || value === undefined ? null : reasonWord(value))
const time = (value) => (typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null)

const statusOf = (value, now) => {
  const counters = object(value.sinceStart)
  const state = stateWord(value.state)
  return {
    state, reason: reasonOrNull(value.reason),
    signIn: state === 'signed-out' ? 'signed-out' : ['ok', 'syncing', 'attention'].includes(state) ? 'signed-in' : 'unknown',
    version: versionWord(value.version),
    // The service writes the file only when something changes: its age says how long nothing did.
    unchangedSeconds: ageOf(value.updatedAt, now), stateSeconds: ageOf(value.since, now), lastSyncSeconds: ageOf(value.lastSyncAt, now),
    syncedFiles: count(value.syncedFiles), filesInFolder: count(value.filesInFolder), stillBeingWritten: count(value.stillBeingWritten),
    waitingForConversion: count(value.waitingForConversion), heldDeletions: count(object(value.heldDeletions).count), heldSinceSeconds: ageOf(object(value.heldDeletions).since, now),
    waitingChangesFromOtherDevices: count(value.waitingChangesFromOtherDevices), conflictCopies: count(value.conflictCopies),
    notSynced: Object.entries(object(value.notSynced)).map(([word, times]) => ({ what: notSynced(word), count: count(times) })),
    progress: value.progress ? { phase: phase(value.progress.phase), done: count(value.progress.done), total: count(value.progress.total) } : null,
    serverPause: Boolean(value.serverPauseUntil),
    sinceStart: Object.fromEntries([...MOVED, 'converted', 'files', 'lookMs'].map((key) => [key, count(counters[key])])),
  }
}

export const folderSync = async (ctx) => {
  const directory = root(ctx.options.stateDir)
  const status = json(below(directory, 'status.json'), 1024 * 1024)
  const since = ctx.now - (ctx.args.hours ?? 24) * 3_600_000
  const totals = { rounds: 0, quietRounds: 0, failedRounds: 0, ms: 0, maxMs: 0, converted: 0, errors: 0, starts: 0, damagedLines: 0, ...Object.fromEntries(MOVED.map((key) => [key, 0])) }
  const errors = new Map()
  const states = new Map()
  const events = []
  let logState = 'missing'
  let firstMs = 0
  for (const name of ['rounds.old.jsonl', 'rounds.jsonl']) {
    const read = await appended(below(directory, name), 1024 * 1024)
    if (read.state === 'missing') continue
    logState = read.state
    for (const line of read.lines) {
      const entry = parse(line)
      const at = readonly.isObject(entry) ? time(entry.t) : null
      if (!at) { totals.damagedLines += 1; continue }
      if (!firstMs || Date.parse(at) < firstMs) firstMs = Date.parse(at)
      if (Date.parse(at) < since) continue
      const what = kind(entry.k)
      const event = { at, what }
      if (what === 'round' || what === 'quiet') {
        const rounds = what === 'quiet' ? count(entry.rounds) : 1
        totals.rounds += rounds
        if (what === 'quiet') totals.quietRounds += rounds
        totals.ms += count(entry.ms)
        totals.maxMs = Math.max(totals.maxMs, count(what === 'quiet' ? entry.maxMs : entry.ms))
        Object.assign(event, { rounds, ms: count(entry.ms) })
        if (what === 'round') {
          if (entry.ok !== true) totals.failedRounds += 1
          for (const key of MOVED) { totals[key] += count(entry[key]); if (count(entry[key])) event[key] = count(entry[key]) }
          Object.assign(event, { ok: entry.ok === true, conflicts: count(entry.conflicts), failed: count(entry.failed) })
        }
      } else if (what === 'state') {
        Object.assign(event, { state: stateWord(entry.state), reason: reasonOrNull(entry.reason) })
        bump(states, event.reason ?? event.state)
      } else if (what === 'converted') {
        totals.converted += count(entry.notes)
        Object.assign(event, { notes: count(entry.notes), left: count(entry.left) })
      } else if (what === 'conversion-failed' || what === 'turn-failed') {
        totals.errors += 1
        event.error = errorWord(entry.error)
        bump(errors, event.error)
      } else if (what === 'start') totals.starts += 1
      events.push(event)
    }
  }
  events.reverse()
  return {
    complete: status.state === 'ok',
    rows: 'events',
    data: {
      stateDirectory: status.state,
      status: status.state === 'ok' ? statusOf(object(status.value), ctx.now) : null,
      roundLog: logState, roundLogReachesSeconds: firstMs ? Math.max(0, Math.round((ctx.now - firstMs) / 1000)) : null,
      totals, errors: rows(errors), states: rows(states),
      events: list(events),
    },
  }
}
