import fs from 'node:fs'
import path from 'node:path'
import { isSyncablePath, isWindowsUnsafeSyncName, SyncEngine } from '../../src/lib/sync/engine.ts'
import { pathIsSyncExcluded } from '../../src/lib/sync/folderSync.ts'
import { createFolderApi } from './api.mjs'
import { createClock } from './clock.mjs'
import { createConverter, familyOf, isOldNote, leftOf, newOldNotes } from './converter.mjs'
import { createDeletions } from './deletions.mjs'
import { errorWord, FolderTrouble, isFileFault, isShareError, shareTrouble, stateTrouble } from './errors.mjs'
import { createGuard, createLatch } from './guard.mjs'
import { createFolderHost, createStateView } from './host.mjs'
import { createFolderIo } from './io.mjs'
import { createReadiness } from './readiness.mjs'
import { createRounds } from './rounds.mjs'
import { createIgnore, createTracker } from './scan.mjs'
import { sharedRoots } from './shares.mjs'
import { probeState, readJson, takeRequests, writeJson } from './state-dir.mjs'
import { createTrash, emptyKept } from './trash.mjs'

/** How long a copied-in old note is kept back from the sync while it cannot be converted yet. */
const CONVERT_WAIT_MS = 10 * 60_000
const STOP_MS = 6_000
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const FULL = /^Der Speicher des Kontos ist voll|^Der Server ist vorübergehend voll/u

/** The engine's reasons name files; the status only says what kind of problem it is. */
const failureKind = (reason) => {
  if (FULL.test(reason)) return 'no-room'
  if (/limit|zu groß|größer als/iu.test(reason)) return 'too-large'
  if (/beschädigt|unvollständig/iu.test(reason)) return 'damaged'
  if (/gelesen/iu.test(reason)) return 'unreadable'
  if (/name|schreib/iu.test(reason)) return 'name'
  if (/server|fassung/iu.test(reason)) return 'refused'
  return 'other'
}
/** Names kept for `status --names`; the status itself only counts. */
const MAX_NAMES = 500
const tally = (words) => words.reduce((sum, word) => ({ ...sum, [word]: (sum[word] ?? 0) + 1 }), {})

/**
 * One folder in two-way sync: looks at the folder, lets the engine run a cycle when something changed or the account
 * has to be asked, and stays out of the way while the folder, the server or the sign-in is not right.
 * `importer`, `importerSettleMs`, `fetchImpl`, `readMounts`, `folderIo`, `guard`,
 * `longWaitMs`, `pdfWaitMs` and `wallClock` are for the checks. `isOwner` answers whether this process still holds the lock.
 */
export const createService = ({ config, anchor, appVersion, safeStorage, log = () => undefined, importer, fetchImpl, importerSettleMs, readMounts, folderIo, guard: givenGuard, longWaitMs, pdfWaitMs, wallClock = () => Date.now(), isOwner = () => true }) => {
  const counters = { lookMs: 0, files: 0, uploads: 0, uploadedBytes: 0, downloads: 0, downloadedBytes: 0, deletes: 0, written: 0, removed: 0, converted: 0 }
  const io = folderIo ?? createFolderIo()
  const guard = createLatch(givenGuard ?? createGuard({ config, anchor, io, ...(readMounts ? { readMounts } : {}) }))
  const state = createStateView()
  const rounds = createRounds({ stateDir: config.stateDir, now: wallClock })
  const ignore = createIgnore(config.ignore)
  const tracker = createTracker({ settleMs: config.settleSeconds * 1000, tracked: state.tracked })
  const trash = createTrash({ folder: config.folder, io, days: config.trashDays, now: wallClock })
  const readiness = createReadiness({ folder: config.folder, io, settleMs: config.settleSeconds * 1000, ...(longWaitMs === undefined ? {} : { longWaitMs }), ...(pdfWaitMs === undefined ? {} : { pdfWaitMs }) })
  const inState = (operation) => (...args) => { try { return operation(config.stateDir, ...args) } catch (error) { throw stateTrouble(error) } }
  const stateFiles = { readJson: inState(readJson), writeJson: inState(writeJson) }
  const clock = createClock({ ...stateFiles, now: wallClock })
  const { host, look, withheld, blocked, spare, confirmShare, newRound, isBusy, assertGone, removeStaleTemporary } = createFolderHost({ config, guard, io, tracker, trash, ignore, readiness, safeStorage, state, counters })
  const converter = config.convert ? createConverter({
    ...(importer === undefined ? {} : { module: importer }),
    folder: config.folder, deviceName: config.deviceName, appVersion,
    ...(importerSettleMs === undefined ? {} : { settleMs: importerSettleMs }),
    // Offline, signed out or any error: not known, so not ready.
    accountReady: async () => { try { return (await engine.fanoteFormatState()).state === 'converted' } catch { return false } },
    mayConvert: (relative) => {
      if (stopping) throw Object.assign(new Error('Stopping.'), { code: 'stopping' })
      const checked = (entry) => mayLeave(entry.path) && tracker.isSettled(entry) && readiness.isVetted(entry)
      const entry = tracker.entry(relative)
      if (entry) return mayGo.has(relative) && checked(entry)
      const inside = [...tracker.listing()?.files.values() ?? []].filter(({ path: file }) => file.startsWith(`${relative}/`))
      return inside.length > 0 && inside.every((file) => mayGo.has(file.path) && checked(file))
    },
    mayChange: (archive) => {
      if (stopping) throw Object.assign(new Error('Stopping.'), { code: 'stopping' })
      const entry = tracker.entry(archive)
      return Boolean(entry) && mayLeave(archive) && tracker.isSettled(entry)
    },
    checkFolder: () => guard.check(),
  }) : null
  const deletions = createDeletions({
    config, tracker, assertGone,
    ...stateFiles,
    now: wallClock,
    converted: async (missing) => (converter && missing.some(isOldNote) ? converter.removed(missing) : []),
  })
  const server = createFolderApi({ server: config.server, guard, assertGone, pathOf: state.pathOf, counters, ...(fetchImpl ? { fetchImpl } : {}) })
  const engine = new SyncEngine(server.api)

  /** A name the sync cannot bring to the account. The engine passes over these without a word. */
  const hasBadName = (relative) => config.windowsNames && relative.split('/').some(isWindowsUnsafeSyncName)
  const isLocal = (relative) => pathIsSyncExcluded(relative, config.localFolders, config.windowsNames)
  /** Whether the importer may take this file away: it syncs, and it is not in a folder or under a name that stays out. */
  const mayLeave = (relative) => {
    const segments = relative.split('/')
    return !isLocal(relative) && !ignore.file(segments.at(-1)) && !segments.slice(0, -1).some((segment) => ignore.folder(segment))
      && isSyncablePath(relative, { windowsNames: config.windowsNames, foldCase: config.windowsNames, includeAttachments: config.attachments })
  }

  /** The engine's own timers find this closed: a cycle runs only when this service starts it. */
  let open = false
  let stopping = false
  let cycle = null
  let wake = () => undefined
  let asked = []
  let lastCycle = 0
  let lastTidy = 0
  let troubleSince = null
  const status = { state: 'starting', reason: null, since: new Date().toISOString(), lastSyncAt: null }
  /** Old notes copied in: path -> when they were first kept back, and how the importer left them. */
  const oldNotes = new Map()
  /** Old notes are on their way to the importer, and the next look should come soon. */
  let converting = false
  /** The old notes the importer may touch in this round: copied in, or what belongs to one. Synced ones stay as they are. */
  let mayGo = new Set()
  /** Files the account has no room for: not read again before this time, unless they change. */
  const noRoom = new Map()
  /** Conversions that ended with EIO although the share is fine: so many in a row, and when the next one may start. */
  const conversionRest = { tries: 0, until: 0 }

  engine.attach(host, {
    platform: 'linux',
    deviceName: () => config.deviceName,
    automatic: () => false,
    vaultSync: () => open,
    isPathBusy: isBusy,
    excludedPrefixes: () => config.localFolders,
    includeAttachments: () => config.attachments,
    mergeBases: config.mergeBases,
    windowsVolume: config.windowsNames,
    appVersion: () => appVersion,
    reviewMissing: async (missing, trackedFiles) => {
      try { return await deletions.review(missing, trackedFiles) } catch (error) {
        throw guard.trip(isShareError(error) || typeof error?.code === 'string' ? shareTrouble(error) : error)
      }
    },
  })

  // ── Status ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  let written = ''
  let writtenNames = ''
  let statusLost = false
  const publish = () => {
    const snapshot = engine.getState()
    const held = deletions.summary()
    const { progress } = snapshot
    const listing = tracker.listing()
    const problems = new Map()
    const add = (relative, kind) => { if (!problems.has(relative)) problems.set(relative, kind) }
    for (const { path: relative, kind } of readiness.list()) add(relative, kind === 'open' ? 'open-elsewhere' : kind)
    for (const relative of listing?.unreadable ?? []) add(relative, 'unreadable')
    for (const { path: relative, reason } of snapshot.failed) add(relative, failureKind(reason))
    if (listing) {
      for (const relative of listing.files.keys()) if (!isLocal(relative) && hasBadName(relative)) add(relative, 'name')
      for (const relative of listing.unsupported) add(relative, 'name')
      for (const relative of [...listing.links, ...[...blocked].filter((relative) => !tracker.underLink(relative))]) add(relative, 'link')
    }
    const value = {
      // A first sync can take hours; `ok` is only said when a round is through.
      state: cycle && progress && ['ok', 'starting'].includes(status.state) ? 'syncing' : status.state,
      reason: status.reason,
      since: status.since,
      pid: process.pid,
      version: appVersion,
      lastSyncAt: status.lastSyncAt ?? snapshot.lastSyncAt,
      syncedFiles: Object.keys(state.tracked()).length,
      filesInFolder: counters.files,
      stillBeingWritten: tracker.unsettled().length,
      waitingForConversion: [...withheld.values()].filter((why) => why === 'convert').length,
      heldDeletions: { count: held.held, since: held.heldSince, token: held.token },
      notSynced: tally([...problems.values()]),
      waitingChangesFromOtherDevices: snapshot.heldRemote,
      conflictCopies: snapshot.openConflicts,
      progress: progress ? { phase: progress.phase, done: progress.done, total: progress.total } : null,
      serverPauseUntil: server.pause() ? new Date(server.pause().until).toISOString() : null,
      sinceStart: { ...counters },
    }
    const names = [...problems].slice(0, MAX_NAMES).map(([name, kind]) => ({ kind, name }))
    const namesText = JSON.stringify(names)
    if (namesText !== writtenNames) {
      writtenNames = namesText
      // In a private file of its own: status.json and the log hold no names.
      try { writeJson(config.stateDir, 'not-synced.json', names) } catch { writtenNames = '' }
    }
    const text = JSON.stringify(value)
    if (text === written) return
    written = text
    try { writeJson(config.stateDir, 'status.json', { updatedAt: new Date().toISOString(), ...value }) } catch (error) { written = ''; if (!statusLost) log('error', 'status-not-written', { kind: errorWord(error) }); statusLost = true; return }
    statusLost = false
  }
  const setState = (next, reason = null) => {
    if (status.state !== next || status.reason !== reason) {
      status.state = next
      status.reason = reason
      status.since = new Date().toISOString()
      log(['ok', 'starting', 'stopped'].includes(next) ? 'info' : 'warn', 'state', { state: next, ...(reason ? { reason } : {}) })
      rounds.event('state', { state: next, reason })
    }
    if (next === 'paused') troubleSince ??= performance.now()
    else troubleSince = null
    publish()
  }

  // ── One turn ───────────────────────────────────────────────────────────────────────────────────────────────────────

  const sleep = (ms) => new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done() { clearTimeout(timer); wake = () => undefined; resolve() }
    wake = done
  })

  const runCycle = async () => {
    const before = { ...counters }
    open = true
    try {
      cycle = engine.syncNow('manual')
      await cycle
      await engine.flushMergeBases()
    } finally {
      open = false
      cycle = null
      deletions.save()
    }
    lastCycle = performance.now()
    const snapshot = engine.getState()
    const until = server.fullUntil()
    if (until) {
      for (const { path: relative, reason } of snapshot.failed) {
        const entry = tracker.entry(relative)
        if (entry && FULL.test(reason)) noRoom.set(relative, { until, size: entry.size, mtimeMs: entry.mtimeMs })
      }
    }
    const moved = Object.fromEntries(['uploads', 'uploadedBytes', 'downloads', 'downloadedBytes', 'deletes', 'written', 'removed'].map((key) => [key, counters[key] - before[key]]).filter(([, amount]) => amount))
    if (Object.keys(moved).length) log('info', 'synced', moved)
    return snapshot
  }

  /** Reads the outcome of a cycle (or of a failed step) into the status. True when the cycle went through. */
  const settle = (snapshot) => {
    if (snapshot.status === 'signed-out') { setState('signed-out', snapshot.error ? 'session-ended' : 'not-signed-in'); return false }
    if (snapshot.foreignVault !== null && snapshot.foreignVault !== undefined) { setState('paused', 'folder-of-another-account'); return false }
    if (guard.trouble()) { setState('paused', guard.trouble().kind); return false }
    const pause = server.pause()
    if (pause) { setState('waiting', pause.status === 426 ? 'update-required' : 'server-busy'); return false }
    if (snapshot.status === 'offline') { setState('waiting', 'offline'); return false }
    if (snapshot.status === 'paused') { setState('waiting', 'server-busy'); return false }
    if (snapshot.status === 'error') { setState('error', 'sync-failed'); return false }
    status.lastSyncAt = snapshot.lastSyncAt
    if (deletions.summary().held) setState('attention', 'deletions-need-confirmation')
    else if (server.fullUntil()) setState('attention', server.fullReason())
    else setState('ok')
    return true
  }

  /** null: not known now. */
  const accountConverted = async () => {
    try { return (await engine.fanoteFormatState({ maxAgeMs: 60_000 })).state === 'converted' } catch { return null }
  }

  /** Decides which files the engine does not see in the coming cycle. Returns whether old notes wait for the importer. */
  const holdBack = async () => {
    withheld.clear()
    for (const relative of readiness.held()) withheld.set(relative, 'not-ready')
    const now = Date.now()
    for (const [relative, wait] of noRoom) {
      const entry = tracker.entry(relative)
      if (!server.fullUntil() || wait.until <= now || !entry || entry.size !== wait.size || entry.mtimeMs !== wait.mtimeMs) noRoom.delete(relative)
      else withheld.set(relative, 'no-room')
    }
    const tracked = state.tracked()
    converting = false
    const all = converter ? [...tracker.listing().files.values()].filter((entry) => isOldNote(entry.path) && mayLeave(entry.path)) : []
    const found = newOldNotes(all, (relative) => relative in tracked)
    mayGo = new Set(found.map((entry) => entry.path))
    for (const relative of oldNotes.keys()) if (!tracker.entry(relative)) oldNotes.delete(relative)
    if (!found.length) return false
    const converted = await accountConverted()
    if (converted === false) return false
    let due = false
    for (const entry of found) {
      let note = oldNotes.get(entry.path)
      if (!note || note.size !== entry.size || note.mtimeMs !== entry.mtimeMs) oldNotes.set(entry.path, note = { since: now, size: entry.size, mtimeMs: entry.mtimeMs, done: false })
      // A damaged PDF syncs as it is.
      if (readiness.isDamaged(entry.path)) note.done = true
      if (note.done || now - note.since > CONVERT_WAIT_MS) continue
      if (withheld.has(entry.path)) { note.since = now; continue }
      if (!(entry.path in tracked)) withheld.set(entry.path, 'convert')
      converting = true
      if (converted === true && tracker.isSettled(entry) && !stopping) {
        try { if (await readiness.vet(entry)) due = performance.now() >= conversionRest.until } catch (error) { await spare(entry.path, error) }
      }
      if (readiness.kindOf(entry.path)) withheld.set(entry.path, 'not-ready')
    }
    return due
  }

  /** The old notes that were copied in become archives. Runs between cycles, after one that went through. */
  const convert = async () => {
    const exclude = await sharedRoots(engine, server.api)
    if (!exclude) return
    const missing = engine.getState().failed.map(({ path: relative }) => relative)
    const maxArchiveBytes = await engine.uploadLimitBytes()
    const { files, skipped } = tracker.listing()
    const local = [...files.keys()].filter(isLocal).map((relative) => relative.split('/'))
    const localFolders = new Set(config.localFolders)
    for (const setting of config.localFolders) for (const segments of local) {
      // The same folder in the spelling it has here.
      const prefix = segments.slice(0, setting.split('/').length).join('/')
      if (pathIsSyncExcluded(prefix, [setting], config.windowsNames)) localFolders.add(prefix)
    }
    const unchecked = [...files.keys()].filter((relative) => isOldNote(relative) && !isLocal(relative) && !mayLeave(relative))
    const onRemoved = (paths) => {
      const tracked = state.tracked()
      for (const relative of paths) {
        tracker.removed(relative)
        // An old note that had synced: a delete like one in the app, not one that counts as missing.
        if (relative in tracked) engine.markDeleted(relative)
      }
    }
    let result
    try {
      result = await converter.run({ exclude: [...exclude, ...localFolders, ...skipped, ...unchecked, ...missing], maxArchiveBytes, onRemoved, stopped: () => stopping })
    } catch (error) {
      if (error instanceof FolderTrouble) {
        // EIO, on one note it seems: which one, the next full reads tell. The originals are where they were.
        try { await confirmShare('conversion', error) } catch (worse) { throw guard.trip(worse) }
        readiness.forgetVetted()
        conversionRest.tries += 1
        conversionRest.until = performance.now() + Math.min(HOUR_MS, config.settleSeconds * 1000 * 2 ** conversionRest.tries)
      }
      // No free space, a copy that did not compare equal: the originals are where they were, and it is tried again.
      if (!stopping) { log('warn', 'conversion-failed', { kind: errorWord(error) }); rounds.event('conversion-failed', { error: errorWord(error) }) }
      return
    }
    conversionRest.tries = 0
    counters.converted += result.converted
    // The synced notes that stay as they are count as no leftovers.
    const asked = new Set([...mayGo].map(familyOf))
    const left = [...result.left.keys()].filter((relative) => asked.has(relative)).length
    if (result.converted || result.waiting) {
      log('info', 'converted', { notes: result.converted, left, ...(result.waiting ? { waiting: result.waiting } : {}) })
      // While only waiting, the same line would come back with every round.
      if (result.converted) rounds.event('converted', { notes: result.converted, left })
    }
    if (result.waiting) return
    const howLeft = leftOf(result.left)
    for (const [relative, note] of oldNotes) {
      const left = howLeft(relative)
      // The importer could not read what could be read before: tried again after a pause, like any such file.
      if (left?.reason === 'unreadable' && !readiness.kindOf(relative)) readiness.unreadable(relative, tracker.entry(relative))
      if (readiness.kindOf(relative)) continue
      // Cannot be converted (damaged, shared, too large): it syncs as it is. Passing reasons are tried again.
      if ((!left || !left.passing) && tracker.isSettled(tracker.entry(relative) ?? { path: relative })) note.done = true
    }
  }

  const changedHere = () => {
    const tracked = state.tracked()
    const failed = new Set(engine.getState().failed.map(({ path: relative }) => relative))
    for (const entry of tracker.listing().files.values()) {
      if (!tracker.isSettled(entry) || withheld.has(entry.path) || failed.has(entry.path)) continue
      const base = tracked[entry.path]
      if (!base || base.size !== entry.size || base.mtimeMs !== entry.mtimeMs) return true
    }
    return false
  }

  /** Looks, and syncs when there is a reason to. Returns how long to rest, in milliseconds. */
  const turn = async (force = false) => {
    const poll = config.pollSeconds * 1000
    const { status: engineState, account } = engine.getState()
    if (engineState === 'signed-out' || (engineState === 'error' && !account)) {
      // Signed in again by the `login` command in another process?
      if (!fs.existsSync(path.join(config.stateDir, 'sync', 'account.secret'))) { settle(engine.getState()); return Math.min(poll, 10_000) }
      await engine.start()
      if (!engine.getState().account) { settle(engine.getState()); return poll }
      // Signed in: not "signed out" for as long as the first round takes (`syncing` while it moves files).
      setState('starting')
    }
    try {
      newRound()
      clock.tick()
      await look()
      deletions.looked()
      await removeStaleTemporary()
      const pause = server.pause()
      if (pause) { settle(engine.getState()); return Math.min(poll, pause.until - Date.now() + 100) }
      const conversion = await holdBack()
      const missing = tracker.missingCount() > deletions.summary().held || deletions.pending()
      const due = force || conversion || missing || changedHere() || !lastCycle || performance.now() - lastCycle >= config.remoteSeconds * 1000
      if (due && !stopping) {
        // What cannot be recorded is not done.
        try { await probeState(config.stateDir, state.bytes() * 2 + 1024 * 1024) } catch (error) { throw stateTrouble(error) }
        publish()
        const before = { ...counters }
        const began = performance.now()
        const snapshot = await runCycle()
        const ms = performance.now() - began
        const through = settle(snapshot)
        rounds.round({ ms, ok: through, before, after: counters, openConflicts: snapshot.openConflicts, notSynced: snapshot.failed.length })
        if (!through) lastCycle = 0
        else if (conversion && !stopping) {
          await convert()
          await look()
        }
        if (status.state === 'ok' && clock.isTrusted() && wallClock() - lastTidy > DAY_MS) {
          lastTidy = wallClock()
          await trash.empty(() => guard.check())
          await emptyKept(config.stateDir, config.trashDays, wallClock())
        }
      }
    } catch (error) {
      if (error instanceof FolderTrouble) setState('paused', error.kind)
      else { setState('error', 'sync-failed'); log('error', 'turn-failed', { kind: errorWord(error) }); rounds.event('turn-failed', { error: errorWord(error) }) }
      // After trouble the account is asked again at once, not at the end of the usual pause.
      lastCycle = 0
    }
    publish()
    // Files that still move, or that just went missing, get their second look soon. A slow share gets more rest.
    const soon = tracker.listing() && (tracker.unsettled().length > 0 || converting || deletions.pending() || tracker.missingCount() > deletions.summary().held)
    return Math.max(soon ? Math.min(poll, config.settleSeconds * 1000 + 50) : poll, counters.lookMs * 5)
  }

  let requestsLost = false
  const answerRequests = () => {
    let requests = []
    try { requests = takeRequests(config.stateDir); requestsLost = false } catch (error) {
      if (!requestsLost) log('error', 'requests-not-read', { kind: errorWord(error) })
      requestsLost = true
    }
    for (const request of requests) {
      log('info', 'request', { kind: request.kind })
      if (request.kind === 'confirm-deletions') {
        request.answer(deletions.confirm(request.token, request.action === 'restore' ? 'restore' : 'delete'))
        publish()
        wake()
      } else {
        asked.push(request)
        if (request.kind === 'logout') engine.logout().catch((error) => log('warn', 'logout-failed', { kind: errorWord(error) })).finally(() => wake())
        wake()
      }
    }
  }

  const summary = () => ({ state: status.state, reason: status.reason, syncedFiles: Object.keys(state.tracked()).length, heldDeletions: deletions.summary().held })

  /** Looks twice, so files are known to rest, and runs one cycle. */
  const syncOnce = async () => {
    server.retryUploads()
    noRoom.clear()
    readiness.retry()
    let conversionsBefore = counters.converted
    await turn(true)
    for (let again = 0; again < 5 && !stopping; again += 1) {
      const waits = tracker.unsettled().length || deletions.pending() || converting
      if (!waits && counters.converted === conversionsBefore) break
      conversionsBefore = counters.converted
      await sleep(config.settleSeconds * 1000 + 50)
      await turn(true)
    }
    return summary()
  }

  const begin = async () => {
    await engine.start()
    publish()
  }

  const stop = async () => {
    if (stopping) return
    stopping = true
    wake()
    const running = cycle
    engine.dispose()
    // Nothing is waited for on the network: an upload that did not finish goes on from its last part next time.
    server.api.abortInFlight()
    if (running) await Promise.race([running, new Promise((resolve) => { setTimeout(resolve, STOP_MS).unref() })])
    deletions.save()
    rounds.flush()
  }

  return {
    config, engine, host, guard, tracker, deletions, counters, server, status, begin, turn, syncOnce, stop, summary, publish, settle, sleep,
    /** Runs until `stop`. Resolves to the exit code. */
    async run() {
      await begin()
      rounds.event('start')
      const requests = setInterval(answerRequests, 1000)
      const progress = setInterval(() => { if (cycle) publish() }, 5000)
      try {
        while (!stopping) {
          if (!isOwner()) { log('error', 'lock-lost'); return 70 }
          let rest
          if (asked.length) {
            const now = asked
            asked = []
            const manual = now.some(({ kind }) => kind === 'sync-now')
            const result = manual ? await syncOnce() : (settle(engine.getState()), summary())
            for (const request of now) request.answer({ ok: true, ...result })
            rest = 0
          } else rest = await turn()
          if (stopping) break
          if (config.exitAfterPausedMinutes && troubleSince !== null && performance.now() - troubleSince > config.exitAfterPausedMinutes * 60_000) {
            log('warn', 'exit-after-pause', { minutes: config.exitAfterPausedMinutes })
            return 75
          }
          if (!asked.length) await sleep(rest)
        }
        return 0
      } finally {
        clearInterval(requests)
        clearInterval(progress)
        for (const request of asked) request.answer({ ok: false, reason: 'stopped' })
        if (stopping) setState('stopped')
        rounds.flush()
      }
    },
  }
}
