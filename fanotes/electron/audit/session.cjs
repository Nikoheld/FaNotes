'use strict'

// Whether an agent may look, and until when: one small file in the profile, <profile>/.audit/session.json. The app writes
// it after the owner said yes in a dialog of the system (access-host.cjs); the tools read it before, during and after
// every call. The file is what carries the permission, because the tools run without the app.
//
// It is no wall against a program that runs as the same user: that one can write this file, and it can read every note
// without it. What the rules here do prevent: a file that came by sync, with a backup or from another computer; one that
// another user of the computer put there; one that goes on after an update, a restart, another vault or its own end.
//
// Beside it lies the mark of the app, open.json: "I began exactly this session, and I have not ended it". Every end takes
// it away, also the one when FaNotes is closed. So it is only still there after a crash, a kill or a start that failed,
// and a session without its mark counts nowhere.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomBytes } = require('node:crypto')
const { auditFolder } = require('./pseudonyms.cjs')

const MINUTE = 60_000
/** What the owner can choose from, in minutes. The longest is also the most a file is believed. */
const CHOICES = Object.freeze([15, 60, 240, 480])
const LONGEST_MS = Math.max(...CHOICES) * MINUTE
const NAME = 'session.json'
const MARK = 'open.json'
const MAX_BYTES = 4096
/** The start of the computer is worked out from its clock and moves a little when that is set. */
const START_SLACK_MS = MINUTE
/** Why it ended. The tools say three of them to the agent; the access log has them all. */
const ENDS = Object.freeze(['stopped-by-owner', 'closed', 'expired', 'updated', 'off', 'other-vault', 'restarted', 'clock', 'in-vault', 'not-from-here', 'removed'])
const POSIX = typeof process.getuid === 'function'

const sessionFile = (userData) => path.join(auditFolder(userData), NAME)
const markFile = (userData) => path.join(auditFolder(userData), MARK)
const digest = (raw) => createHash('sha256').update(raw).digest('hex')
const vaultMark = (vaultPath) => createHash('sha256').update(`vault\0${path.resolve(vaultPath)}`).digest('hex').slice(0, 32)

let bootId
const readBootId = () => {
  if (bootId === undefined) { try { bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() } catch { bootId = '' } }
  return bootId
}
/** Which run of the computer this is. Its start by the clock also shows a clock that was put back. */
const bootMark = (now) => ({ id: readBootId(), start: Math.round(now - os.uptime() * 1000) })

/** Real path of a folder, or the path itself where it is not there now. */
const real = (folder) => { try { return fs.realpathSync.native(folder) } catch { return path.resolve(folder) } }
const isInside = (folder, item) => { const way = path.relative(folder, item); return way === '' || (way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way)) }
/** Whether the profile is in one of the folders whose files come and go by sync: then a permission could come that way. */
const profileInside = (userData, folders) => { const profile = real(userData); return folders.some((folder) => folder && isInside(real(folder), profile)) }

/** At most this many folders that do not answer are waited for at once: each holds one of the few threads for files. */
const MOST_HANGING = 2
/**
 * The same for the app, which must not stand still because a network drive is gone. A folder that does not answer in time
 * is judged by its name: the profile is not behind it, for the profile does answer.
 */
function createProfileInside({ resolve = (folder) => fs.promises.realpath(folder), waitMs = 700 } = {}) {
  const hanging = new Map()
  const realLater = async (folder) => {
    const plain = path.resolve(folder)
    if (!hanging.has(folder)) {
      if (hanging.size >= MOST_HANGING) return plain
      hanging.set(folder, resolve(folder).catch(() => plain).finally(() => hanging.delete(folder)))
    }
    let timer
    try { return await Promise.race([hanging.get(folder), new Promise((done) => { timer = setTimeout(done, waitMs, plain) })]) } finally { clearTimeout(timer) }
  }
  return async (userData, folders) => {
    const profile = await realLater(userData)
    for (const folder of new Set(folders)) if (folder && (isInside(path.resolve(folder), path.resolve(userData)) || isInside(await realLater(folder), profile))) return true
    return false
  }
}

const isTime = (value) => Number.isSafeInteger(value) && value > 0
const parse = (raw) => {
  let value
  try { value = JSON.parse(raw) } catch { return null }
  if (!value || typeof value !== 'object' || value.v !== 1 || !/^[0-9a-f]{16}$/u.test(value.id)) return null
  if (!isTime(value.from) || !isTime(value.until) || value.until <= value.from || value.until - value.from > LONGEST_MS) return null
  if (typeof value.app !== 'string' || typeof value.vault !== 'string' || typeof value.boot?.id !== 'string' || !Number.isFinite(value.boot?.start)) return null
  if (value.on !== true && !(value.on === false && ENDS.includes(value.reason) && isTime(value.ended))) return null
  return value
}

/** Nobody but this user may have written it. `kind`: 'isFile' or 'isDirectory'. */
const isOurs = (info, kind) => info[kind]() && (!POSIX || (info.uid === process.getuid() && (info.mode & (kind === 'isFile' ? 0o077 : 0o022)) === 0))

/** The text of one of the two files; null when it is not there or does not count: a link, somebody else's, too large. */
function readOurs(file) {
  let handle
  try {
    if (!isOurs(fs.lstatSync(path.dirname(file)), 'isDirectory') || !fs.lstatSync(file).isFile()) return null
    handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0))
    const info = fs.fstatSync(handle)
    if (!isOurs(info, 'isFile') || info.nlink !== 1 || info.size > MAX_BYTES) return null
    const buffer = Buffer.alloc(MAX_BYTES)
    return buffer.toString('utf8', 0, fs.readSync(handle, buffer, 0, MAX_BYTES, 0))
  } catch { return null } finally { if (handle !== undefined) fs.closeSync(handle) }
}

/** `{ raw, session }`; null when there is none that counts. */
function readSession(userData) {
  const raw = readOurs(sessionFile(userData))
  const session = raw === null ? null : parse(raw)
  return session && { raw, session }
}
/** Whether the app began exactly this session and has not ended it. `raw`: from readSession. */
const isOpen = (userData, raw) => readOurs(markFile(userData)) === digest(raw)

/** Why a session that says "on" does not count (any more); null when it does. `inVault`: what profileInside said. */
function endOf(session, { now, version, vaultPath, inVault = false }) {
  if (now >= session.until) return 'expired'
  const boot = bootMark(now)
  if (session.boot.id !== boot.id) return 'restarted'
  if (now < session.from) return 'clock'
  if (Math.abs(session.boot.start - boot.start) > START_SLACK_MS) return boot.id ? 'clock' : 'restarted'
  if (session.app !== version) return 'updated'
  if (!vaultPath || session.vault !== vaultMark(vaultPath)) return 'other-vault'
  return inVault ? 'in-vault' : null
}

/** `until`: when the owner has read an end time and answered later. */
const newSession = ({ now, minutes, until = now + minutes * MINUTE, version, vaultPath }) => ({
  v: 1, id: randomBytes(8).toString('hex'), on: true, from: now, until, app: version, vault: vaultMark(vaultPath), boot: bootMark(now),
})

/** Puts a file in place, all of it or nothing. */
function putFile(file, raw) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temporary, raw, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, file)
  } catch (error) {
    try { fs.unlinkSync(temporary) } catch { /* never written */ }
    throw error
  }
  return raw
}
/** The session alone, without its mark. Returns what is in the file now. */
const writeSession = (userData, session) => putFile(sessionFile(userData), `${JSON.stringify(session)}\n`)
/** Begins a session: its mark, then the session. Only for access-host.cjs, after the yes of the owner. */
function openSession(userData, session) {
  putFile(markFile(userData), digest(`${JSON.stringify(session)}\n`))
  try { return writeSession(userData, session) } catch (error) { closeMark(userData); throw error }
}
/** Without the mark no session counts. False when it is still there. */
function closeMark(userData) {
  const file = markFile(userData)
  try { fs.unlinkSync(file) } catch (error) {
    if (error?.code === 'ENOENT') return true
    try { fs.writeFileSync(file, '', { flag: fs.constants.O_WRONLY | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0) }) } catch { return false }
  }
  return true
}

/**
 * Ends a session for good. A tool may hold the file open just now, and Windows then refuses to replace or delete it: the
 * end must not depend on that, so there are three ways, and without its mark the session is over as well. Throws when
 * nothing of it works.
 */
function endSession(userData, session, reason, now) {
  let failed = null
  let raw = ''
  try { raw = writeEnd(userData, session, reason, now) } catch (error) { failed = error }
  if (!closeMark(userData) && failed) throw failed
  return raw
}
function writeEnd(userData, session, reason, now) {
  const ended = { ...session, on: false, ended: now, reason }
  try { return writeSession(userData, ended) } catch { /* the next way */ }
  const file = sessionFile(userData)
  try {
    const raw = `${JSON.stringify(ended)}\n`
    fs.writeFileSync(file, raw, { flag: fs.constants.O_WRONLY | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0) })
    return raw
  } catch { /* the next way */ }
  try { fs.unlinkSync(file) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  return ''
}

module.exports = { CHOICES, ENDS, LONGEST_MS, closeMark, createProfileInside, endOf, endSession, isOpen, markFile, newSession, openSession, profileInside, putFile, readOurs, readSession, sessionFile, writeSession }
