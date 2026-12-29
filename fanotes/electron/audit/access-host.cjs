'use strict'

// The app's side of the audit access: switch it on (only after a yes of the owner in a dialog of the system), show it,
// end it. The permission itself is a file (session.cjs); the tools ask it themselves. While it is
// on, the app also listens for them (`live`, live-host.cjs); that connection begins and ends with it.
//
// Two rules hold the switch in the owner's hand. The only call that begins an access asks first, in a dialog that no page
// can answer. And an access it did not begin itself is ended: while the app runs as soon as its file appears, at a start
// when the mark of the app is missing (session.cjs). There is none after FaNotes was closed: that ends the access.
//
// While the access is off, the system reports changes in the folder .audit, and once a minute the app looks whether that
// is still the same folder: one that was put back from a backup is not reported everywhere.

const fs = require('node:fs')
const path = require('node:path')
const { createAccessLog } = require('./access-log.cjs')
const { clearKept, endKept, listKept, tidyKept } = require('./kept.cjs')
const { createPlaces } = require('./permission.cjs')
const { auditFolder } = require('./pseudonyms.cjs')
const { CHOICES, closeMark, createProfileInside, endOf, endSession, isOpen, markFile, newSession, openSession, readSession, sessionFile } = require('./session.cjs')
const { copyTool } = require('./tool-copy.cjs')

const SETTLE_MS = 60
/** An end that could not be written is tried again after this time. */
const LOOK_MS = 5000
/** While the folder is missing or cannot be watched there are no reports: then the app looks this often itself. */
const BLIND_MS = 1000
/** And this often whether the folder is still the one that is watched. */
const FOLDER_MS = 60_000

/**
 * `options`: userData(), version, launch ({ packaged, appImage, portable, execPath, platform }), confirm({ minutes, until }) -> true
 * for yes, begun({ until }) for the notice, changed(state) for windows and titles, record(event, details) for the journal,
 * now(), live (live.cjs): open({ session, holds, log }), close(). For tests: watch (fs.watch), folderMs, resolve (the real path of a folder).
 */
function createAccessHost(options) {
  const now = options.now ?? Date.now
  /** `{ raw, session }` of the access that is on. */
  let current = null
  let asking = false
  /** How often FaNotes was closed: a yes from before that is none. */
  let closings = 0
  let watcher = null
  let watched = false
  /** Which folder is watched; null when that is not known, which is no answer of idOf. */
  let watchedId = null
  /** When the last try to watch began. */
  let began = 0
  let opened = false
  let timer = null
  let soon = null
  let closed = false
  let places = null
  let log = null
  const userData = () => options.userData()
  const placesOf = () => (places ??= createPlaces(userData()))()
  const logOf = () => (log ??= createAccessLog({ userData: userData(), now }))
  const profileInside = createProfileInside(options.resolve ? { resolve: options.resolve } : {})
  const quiet = (work) => { try { return work() } catch { return undefined } }

  /** Whether the access still is what it was, by the files and the clock. Asked by the live connection at every call. */
  const holds = (own) => {
    if (closed || !current || current.session.id !== own.id) return false
    const found = quiet(() => readSession(userData()))
    if (!found || found.raw !== current.raw || !isOpen(userData(), found.raw)) return false
    const place = quiet(placesOf)
    return endOf(found.session, { now: now(), version: options.version, vaultPath: place?.vaultPath ?? null }) === null
  }
  const connect = () => { const { session } = current; quiet(() => { void Promise.resolve(options.live?.open({ session, holds: () => holds(session), log: (call) => logOf().call(call) })).catch(() => {}) }) }
  /** Before anything else at every end: no call is finished after it, whether or not the rest works. */
  const disconnect = () => { quiet(() => options.live?.close()) }

  const state = () => (current ? { on: true, from: current.session.from, until: current.session.until } : { on: false })
  const tell = () => { quiet(() => options.changed?.(state())) }

  const folderMs = options.folderMs ?? FOLDER_MS
  /** With its birth: a file system can give the number of a deleted folder to the next one. */
  const idOf = (folder) => { try { const info = fs.lstatSync(folder, { bigint: true }); return `${info.dev}|${info.ino}|${info.birthtimeNs}` } catch { return '' } }
  const look = () => {
    if (closed) return
    if (!watched || idOf(auditFolder(userData())) !== watchedId) watch()
    check()
    // A program held a picture open when the access ended (Windows), or a tool was killed with one in its hands.
    if (!current) quiet(() => endKept(userData()))
  }
  const wait = (atLeast = 20) => {
    clearTimeout(timer)
    timer = null
    if (closed || !opened) return
    const left = current ? Math.max(atLeast, current.session.until - now()) : Infinity
    timer = setTimeout(look, Math.min(left, watched && watchedId !== null ? folderMs : Math.min(folderMs, Math.max(SETTLE_MS, BLIND_MS - (performance.now() - began)))))
    timer.unref?.()
  }

  /** The end of an access: the file first, then the log, then the windows. Throws when the file cannot be changed; then it stays on, and stays shown. */
  const end = (session, reason) => {
    disconnect()
    try { endSession(userData(), session, reason, now()) } catch (error) { wait(LOOK_MS); throw error }
    quiet(() => logOf().ended(session, reason))
    if (current && current.session.id !== session.id) quiet(() => logOf().ended(current.session, 'removed'))
    quiet(() => options.record?.('access-off', { reason }))
    current = null
    quiet(() => endKept(userData()))
    wait()
    tell()
  }

  /** Looks at the file: ended, gone, over, or not ours. Never throws. */
  function check() {
    if (closed) return
    const found = quiet(() => readSession(userData()))
    if (found?.session.on) {
      // Without its mark the tools give no answers any more: then the bar must not say that it is on.
      let reason = found.raw !== current?.raw ? 'not-from-here' : isOpen(userData(), found.raw) ? null : 'removed'
      if (!reason) {
        const place = quiet(placesOf)
        reason = endOf(found.session, { now: now(), version: options.version, vaultPath: place?.vaultPath ?? null })
        // Settings that cannot be read just now say nothing about the vault.
        if (reason === 'other-vault' && !place) reason = null
      }
      if (reason) quiet(() => end(found.session, reason))
      else wait()
      return
    }
    quiet(() => {
      if (current) {
        // A tool ended it and wrote that down (`off`), or the file is gone.
        const { session } = current
        disconnect()
        current = null
        endKept(userData())
        closeMark(userData())
        if (found?.session.id !== session.id) quiet(() => logOf().ended(session, 'removed'))
        quiet(() => options.record?.('access-off', { reason: found?.session.id === session.id ? found.session.reason : 'removed' }))
        tell()
      }
    })
    wait()
  }

  /** The first report counts: many of them must not put the look off. */
  const lookSoon = () => {
    if (soon || closed) return
    soon = setTimeout(() => { soon = null; look() }, SETTLE_MS)
    soon.unref?.()
  }

  const watch = () => {
    quiet(() => watcher?.close())
    watcher = null
    watched = false
    watchedId = null
    began = performance.now()
    // One that says so or fails right after every start waits its second, or the app would do nothing else.
    const again = () => { if (performance.now() - began >= BLIND_MS) lookSoon(); else wait() }
    quiet(() => {
      const folder = auditFolder(userData())
      // Only this folder: the profile itself may be on its way back from a backup.
      if (!idOf(folder)) fs.mkdirSync(folder, { mode: 0o700 })
      const id = idOf(folder)
      const name = path.basename(sessionFile(userData()))
      const mine = (options.watch ?? fs.watch)(folder, { persistent: false }, (_event, changed) => {
        // Its own name, on Windows its whole path: the folder was moved or deleted, and what stands there now is another
        // one, also with the same number.
        const what = changed ? path.basename(String(changed)) : name
        if (closed || ![name, path.basename(markFile(userData())), path.basename(folder)].includes(what)) return
        if (what === path.basename(folder)) lost(); else lookSoon()
      })
      // Closed at once: Windows says without a pause that the folder was deleted, some thousand times a second.
      const lost = () => {
        quiet(() => mine.close())
        if (watcher !== mine) return
        watched = false
        watchedId = null
        watcher = null
        again()
      }
      watcher = mine
      watched = true
      watchedId = id
      // Windows can say this way too that the folder was deleted.
      mine.on('error', lost)
    })
  }

  /** Why the access cannot be switched on here; null when it can. Never waits long for a drive that is gone. */
  const blocked = async () => {
    // Its tool is unpacked anew at every start and gone when the app is closed: no program could be set up with it.
    if (options.launch?.portable) return 'portable'
    const place = quiet(placesOf)
    if (!place) return 'no-vault'
    if (await profileInside(userData(), [place.vaultPath, ...place.folders])) return 'in-vault'
    // An access that nobody would see begin or change: this folder must be the one that is watched.
    if (opened && !closed && (!watched || idOf(auditFolder(userData())) !== watchedId)) look()
    return watched ? null : 'no-watch'
  }
  const refuse = (code) => { throw Object.assign(new Error('The access is not possible here.'), { code }) }

  /** Asks the owner, then begins. Resolves to whether it is on now. */
  const begin = async (minutes) => {
    if (!CHOICES.includes(minutes)) throw new TypeError('Unknown time.')
    if (closed || current || asking) return Boolean(current)
    asking = true
    try {
      const why = await blocked()
      if (why) refuse(why)
      const vaultPath = placesOf()?.vaultPath
      // What the owner reads is what holds, however long the question stays open.
      const until = now() + minutes * 60_000
      const before = closings
      if (await options.confirm({ minutes, until }) !== true || closed) return false
      const still = await blocked()
      if (still) refuse(still)
      // The yes was for the vault that was open then.
      if (!vaultPath || quiet(placesOf)?.vaultPath !== vaultPath) refuse('vault-changed')
      if (closed || closings !== before) return false
      const from = now()
      if (from >= until) refuse('too-late')
      const session = newSession({ now: from, until, version: options.version, vaultPath })
      if (options.launch?.appImage) copyTool(userData(), options.version)
      logOf().tidy()
      // Without a log there is no access.
      logOf().started(session)
      let raw
      try { raw = openSession(userData(), session) } catch (error) { quiet(() => logOf().ended(session, 'removed')); throw error }
      // Read back by the rules of the tools: a disk without rights for files does not pass them.
      if (readSession(userData())?.raw !== raw || !isOpen(userData(), raw)) {
        quiet(() => endSession(userData(), session, 'removed', now()))
        quiet(() => logOf().ended(session, 'removed'))
        refuse('no-rights')
      }
      current = { raw, session }
      connect()
      wait()
      quiet(() => options.record?.('access-on', { minutes }))
      quiet(() => options.begun?.({ until: session.until }))
      tell()
      return true
    } finally { asking = false }
  }

  return {
    /** The profile folder is final and config.json is read. */
    open() {
      opened = true
      const found = quiet(() => readSession(userData()))
      // Only what the app began and did not end: after a crash, a kill or a start that failed.
      if (found?.session.on && quiet(() => isOpen(userData(), found.raw))) current = found
      else quiet(() => closeMark(userData()))
      watch()
      check()
      quiet(() => logOf().tidy())
      quiet(() => tidyKept(userData(), { now: now() }))
      if (current) { connect(); tell() } else { quiet(() => endKept(userData())); quiet(() => options.live?.tidy?.()) }
    },
    begin,
    /** One click in any window. */
    stop() {
      const session = current?.session ?? quiet(() => readSession(userData()))?.session
      if (session?.on) end(session, 'stopped-by-owner')
      return state()
    },
    /**
     * The owner closes FaNotes, logs off or shuts down: the access ends with it. Not after a crash or a start that failed;
     * and not in a second start of the app, which only wakes the first one and never opened this.
     */
    quit() {
      if (!opened || closed) return
      closings += 1
      const session = current?.session ?? quiet(() => readSession(userData()))?.session
      if (session?.on) quiet(() => end(session, 'closed'))
      quiet(() => closeMark(userData()))
    },
    /** After another vault, a linked folder or a sleep of the computer. */
    async check() {
      look()
      if (!current) return
      const place = quiet(placesOf)
      if (place && await profileInside(userData(), [place.vaultPath, ...place.folders]) && current) quiet(() => end(current.session, 'in-vault'))
    },
    state,
    /** What Settings show. */
    async status() {
      const { packaged = false, appImage = '', execPath = '', portable = false, platform = process.platform } = options.launch ?? {}
      const [why, entries] = await Promise.all([blocked().catch(() => null), logOf().shown()])
      const copy = appImage ? copyTool(userData(), options.version) : ''
      return {
        ...state(), choices: [...CHOICES], blocked: why,
        // No command where there is no tool: the portable version, or an AppImage whose tool could not be copied.
        tool: portable || (appImage && !copy) ? null : { packaged, appImage, execPath, platform, entryPath: copy || path.join(__dirname, 'fanotes-audit.cjs') },
        entries, files: listKept(userData()),
      }
    },
    /** What the tools left on this device (kept.cjs): the owner deletes it. Throws when a file is still there. */
    async clearFiles() {
      if (!clearKept(userData())) throw new Error('A file could not be deleted.')
      return this.status()
    },
    /** The app ends. An access that quit() did not end goes on until its time is over: a start that fails can be looked into. */
    close() {
      closed = true
      disconnect()
      clearTimeout(timer)
      clearTimeout(soon)
      quiet(() => watcher?.close())
      watcher = null
    },
  }
}

module.exports = { createAccessHost }
