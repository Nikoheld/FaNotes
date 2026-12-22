'use strict'

// The app's side of the audit access: switch it on (only after a yes of the owner in a dialog of the system), show it,
// end it. The permission itself is a file (session.cjs); the tools never talk to the app.
//
// Two rules hold the switch in the owner's hand. The only call that begins an access asks first, in a dialog that no page
// can answer. And while the app runs, an access it did not begin itself is ended as soon as its file appears. One that is
// already there when the app starts looks the same as one of before the restart: it is shown like any other.
//
// Nothing runs while the access is off, except that the system reports changes in the folder .audit.

const fs = require('node:fs')
const path = require('node:path')
const { createAccessLog } = require('./access-log.cjs')
const { createPlaces } = require('./permission.cjs')
const { auditFolder } = require('./pseudonyms.cjs')
const { CHOICES, endOf, endSession, newSession, profileInside, readSession, sessionFile, writeSession } = require('./session.cjs')
const { copyTool } = require('./tool-copy.cjs')

const SETTLE_MS = 60
/** Without reports of the system, the file is looked at this often while the access is on. */
const LOOK_MS = 5000

/**
 * `options`: userData(), version, launch ({ packaged, appImage, execPath, platform }), confirm({ minutes, until }) -> true
 * for yes, begun({ until }) for the notice, changed(state) for windows and titles, record(event, details) for the journal,
 * now().
 */
function createAccessHost(options) {
  const now = options.now ?? Date.now
  /** `{ raw, session }` of the access that is on. */
  let current = null
  let asking = false
  let watcher = null
  let watched = false
  let timer = null
  let soon = null
  let closed = false
  let places = null
  let log = null
  const userData = () => options.userData()
  const placesOf = () => (places ??= createPlaces(userData()))()
  const logOf = () => (log ??= createAccessLog({ userData: userData(), now }))
  const quiet = (work) => { try { return work() } catch { return undefined } }

  const state = () => (current ? { on: true, from: current.session.from, until: current.session.until } : { on: false })
  const tell = () => { quiet(() => options.changed?.(state())) }

  const wait = (atLeast = 250) => {
    clearTimeout(timer)
    timer = null
    if (!current || closed) return
    const left = current.session.until - now()
    timer = setTimeout(check, Math.max(atLeast, watched ? left : Math.min(left, LOOK_MS)))
    timer.unref?.()
  }

  /** The end of an access: the file first, then the log, then the windows. Throws when the file cannot be changed; then it stays on, and stays shown. */
  const end = (session, reason) => {
    try { endSession(userData(), session, reason, now()) } catch (error) { wait(LOOK_MS); throw error }
    quiet(() => logOf().ended(session, reason))
    if (current && current.session.id !== session.id) quiet(() => logOf().ended(current.session, 'removed'))
    quiet(() => options.record?.('access-off', { reason }))
    current = null
    wait()
    tell()
  }

  /** Looks at the file: ended, gone, over, or not ours. Never throws. */
  function check() {
    if (closed) return
    const found = quiet(() => readSession(userData()))
    if (found?.session.on) {
      let reason = found.raw === current?.raw ? null : 'not-from-here'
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
        current = null
        if (found?.session.id !== session.id) quiet(() => logOf().ended(session, 'removed'))
        quiet(() => options.record?.('access-off', { reason: found?.session.id === session.id ? found.session.reason : 'removed' }))
        tell()
      }
    })
    wait()
  }

  const watch = () => {
    quiet(() => watcher?.close())
    watcher = null
    watched = false
    quiet(() => {
      const folder = auditFolder(userData())
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
      const name = path.basename(sessionFile(userData()))
      watcher = fs.watch(folder, { persistent: false }, (_event, changed) => {
        if (closed || (changed && String(changed) !== name)) return
        clearTimeout(soon)
        soon = setTimeout(check, SETTLE_MS)
        soon.unref?.()
      })
      watched = true
      watcher.on('error', () => { watched = false; quiet(() => watcher?.close()); watcher = null; wait() })
    })
  }

  /** Why the access cannot be switched on here; null when it can. */
  const blocked = () => {
    const place = quiet(placesOf)
    if (!place) return 'no-vault'
    return profileInside(userData(), [place.vaultPath, ...place.folders]) ? 'in-vault' : null
  }

  /** Asks the owner, then begins. Resolves to whether it is on now. */
  const begin = async (minutes) => {
    if (!CHOICES.includes(minutes)) throw new TypeError('Unknown time.')
    if (closed || current || asking) return Boolean(current)
    const why = blocked()
    if (why) throw Object.assign(new Error('The access is not possible here.'), { code: why })
    asking = true
    try {
      if (await options.confirm({ minutes, until: now() + minutes * 60_000 }) !== true || closed) return false
      const place = placesOf()
      if (!place) throw new Error('The vault is not known.')
      const session = newSession({ now: now(), minutes, version: options.version, vaultPath: place.vaultPath })
      if (options.launch?.appImage) copyTool(userData(), options.version)
      if (!watched) watch()
      logOf().tidy()
      // Without a log there is no access.
      logOf().started(session)
      let raw
      try { raw = writeSession(userData(), session) } catch (error) { quiet(() => logOf().ended(session, 'removed')); throw error }
      // Read back by the rules of the tools: a disk without rights for files does not pass them.
      if (readSession(userData())?.raw !== raw) {
        quiet(() => fs.unlinkSync(sessionFile(userData())))
        quiet(() => logOf().ended(session, 'removed'))
        throw Object.assign(new Error('The access is not possible on this disk.'), { code: 'no-rights' })
      }
      current = { raw, session }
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
      const found = quiet(() => readSession(userData()))
      if (found?.session.on) current = found
      watch()
      check()
      if (current) tell()
    },
    begin,
    /** One click in any window. */
    stop() {
      const session = current?.session ?? quiet(() => readSession(userData()))?.session
      if (session?.on) end(session, 'stopped-by-owner')
      return state()
    },
    /** After another vault, a linked folder or a sleep of the computer. */
    check() {
      if (current && quiet(blocked) === 'in-vault') { quiet(() => end(current.session, 'in-vault')); return }
      check()
    },
    state,
    /** What Settings show. */
    status() {
      const { packaged = false, appImage = '', execPath = '', platform = process.platform } = options.launch ?? {}
      const copy = appImage ? copyTool(userData(), options.version) : ''
      return {
        ...state(), choices: [...CHOICES], blocked: quiet(blocked) ?? null,
        // No command for an AppImage whose tool could not be copied: there is none.
        tool: appImage && !copy ? null : { packaged, appImage, execPath, platform, entryPath: copy || path.join(__dirname, 'fanotes-audit.cjs') },
        entries: logOf().recent(60),
      }
    },
    /** The app ends. The access goes on until its time is over: a start can be looked into as well. */
    close() {
      closed = true
      clearTimeout(timer)
      clearTimeout(soon)
      quiet(() => watcher?.close())
      watcher = null
    },
  }
}

module.exports = { createAccessHost }
