import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { UserError } from './errors.mjs'

// Everything the service keeps outside the synced folder: the sign-in, the sync state, the record of the setup, the
// status and the requests of the other commands. One private directory; nothing in it may be open to anybody else.

const REQUESTS = 'requests'
const REQUEST_KINDS = new Set(['sync-now', 'confirm-deletions', 'logout'])

const problemOf = (info, directory) => {
  if (info.isSymbolicLink()) return 'is a symbolic link'
  if (directory ? !info.isDirectory() : !info.isFile()) return directory ? 'is not a directory' : 'is not a regular file'
  if (info.uid !== process.geteuid()) return 'belongs to another user'
  if (info.mode & 0o077) return `is open to other users (mode ${(info.mode & 0o777).toString(8)}, expected ${directory ? '700' : '600'})`
  return null
}

/** Refuses a state directory that others can look into, or that holds such a file. */
export const checkStateDir = (stateDir) => {
  let info
  try { info = fs.lstatSync(stateDir) } catch (error) {
    if (error.code === 'ENOENT') throw new UserError(`The state directory ${stateDir} does not exist. Run the "setup" command first.`)
    throw new UserError(`The state directory ${stateDir} cannot be opened (${error.code}).`)
  }
  const problem = problemOf(info, true)
  if (problem) throw new UserError(`The state directory ${stateDir} ${problem}.`)
  for (const name of ['', 'sync', REQUESTS]) {
    const directory = path.join(stateDir, name)
    let entries
    try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
    for (const entry of entries) {
      let found
      try { found = fs.lstatSync(path.join(directory, entry.name)) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
      const wrong = problemOf(found, found.isDirectory())
      if (wrong) throw new UserError(`${path.join(directory, entry.name)} ${wrong}.`)
    }
  }
}

export const makeStateDir = (stateDir) => {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  checkStateDir(stateDir)
}

/** Writes a small JSON file so that a crash leaves the old or the new one. */
export const writeJson = (stateDir, name, value) => {
  const target = path.join(stateDir, name)
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  const handle = fs.openSync(temporary, 'wx', 0o600)
  try {
    fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`)
    fs.fsyncSync(handle)
  } finally { fs.closeSync(handle) }
  fs.renameSync(temporary, target)
  const directory = fs.openSync(path.dirname(target), 'r')
  try { fs.fsyncSync(directory) } finally { fs.closeSync(directory) }
}

/**
 * Fails when nothing can be stored in the state directory or in `sync/`, where the engine keeps its state, or when less
 * than `room` bytes are free. The files written are small, since this runs before every cycle.
 */
export const probeState = async (stateDir, room = 0) => {
  const { blocks, bavail, bsize } = await fsp.statfs(stateDir)
  if (blocks && bavail * bsize < room) throw Object.assign(new Error('No room for the state.'), { code: 'ENOSPC' })
  for (const directory of [stateDir, path.join(stateDir, 'sync')]) {
    const target = path.join(directory, 'probe.tmp')
    let handle
    try { handle = await fsp.open(target, 'w', 0o600) } catch (error) {
      // Not signed in yet: the engine makes it.
      if (error.code === 'ENOENT' && directory !== stateDir) continue
      throw error
    }
    try { await handle.writeFile(Buffer.alloc(4096, 1)); await handle.sync() } finally { await handle.close(); await fsp.rm(target, { force: true }) }
  }
}

export const readJson = (stateDir, name) => {
  try { return JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8')) } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

const LOCK = 'service.lock'
const LOCK_ALIVE_MS = 5 * 60_000

/** Start time of a process since boot, so a number that was given out again is not taken for the same process. */
const startedAt = (pid) => {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19] } catch { return null }
}
const linkOf = (target) => { try { return fs.readlinkSync(target) } catch { return null } }
const bootOf = () => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() } catch { return null } }

const readLock = (file) => {
  try { return { text: fs.readFileSync(file, 'utf8'), mtimeMs: fs.statSync(file).mtimeMs } } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
const isAlive = ({ text, mtimeMs }) => {
  let holder
  try { holder = JSON.parse(text) } catch { return false }
  if (holder.boot !== bootOf()) return false
  // Another container: its process cannot be seen from here. A running service touches the file every minute.
  if (holder.space !== linkOf('/proc/self/ns/pid')) return Math.abs(Date.now() - mtimeMs) < LOCK_ALIVE_MS
  return startedAt(holder.pid) !== null && startedAt(holder.pid) === holder.started
}

/** Whether a process holds the lock now. Looks only. */
export const isLocked = (stateDir) => { const found = readLock(path.join(stateDir, LOCK)); return found !== null && isAlive(found) }

/**
 * One process per state directory (one state directory per folder: see the marker in guard.mjs). A file in the private
 * directory, where nobody else can put one first. It names its process; one whose process is gone is taken over.
 * Resolves to null while another process holds it, else to `release`, with `release.held()`: false when the file is
 * no longer ours (two takers of a stale file at the same moment: the loser sees it at its next look and stops).
 */
export const takeLock = async (stateDir) => {
  const target = path.join(stateDir, LOCK)
  const mine = { pid: process.pid, started: startedAt(process.pid), boot: bootOf(), space: linkOf('/proc/self/ns/pid'), id: crypto.randomBytes(16).toString('hex') }
  const temporary = `${target}.${mine.id}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(mine), { flag: 'wx', mode: 0o600 })
  try {
    for (let turn = 0; ; turn += 1) {
      try { fs.linkSync(temporary, target); break } catch (error) { if (error.code !== 'EEXIST') throw error }
      const found = readLock(target)
      if (!found) continue
      if (turn > 5 || isAlive(found)) return null
      // Set aside under a name of its own first: only the file that was judged is removed.
      const aside = `${target}.${mine.id}.old`
      try { fs.renameSync(target, aside) } catch (error) { if (error.code === 'ENOENT') continue; throw error }
      if (readLock(aside)?.text !== found.text) {
        try { fs.linkSync(aside, target) } catch (error) { if (error.code !== 'EEXIST') throw error }
        fs.rmSync(aside, { force: true })
        return null
      }
      fs.rmSync(aside, { force: true })
    }
  } finally { fs.rmSync(temporary, { force: true }) }
  const held = () => { const now = readLock(target); return now !== null && now.text.includes(mine.id) }
  const beat = setInterval(() => { try { if (held()) fs.utimesSync(target, new Date(), new Date()) } catch { /* the next one */ } }, 60_000)
  beat.unref()
  const release = () => { clearInterval(beat); if (held()) fs.rmSync(target, { force: true }) }
  release.held = held
  return release
}

// ── Requests of the other commands to the running service ───────────────────────────────────────────────────────────
// Files in the private directory, so only its owner can ask for anything.

export const sendRequest = async (stateDir, kind, data = {}, { timeoutMs = 10 * 60_000, alive = async () => true } = {}) => {
  const directory = path.join(stateDir, REQUESTS)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const id = crypto.randomBytes(8).toString('hex')
  writeJson(directory, `${id}.request.json`, { kind, ...data })
  const answer = path.join(directory, `${id}.answer.json`)
  const until = Date.now() + timeoutMs
  for (let turn = 1; Date.now() < until; turn += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    const value = readJson(directory, `${id}.answer.json`)
    if (value) { fs.rmSync(answer, { force: true }); return value }
    if (turn % 10 === 0 && !await alive()) break
  }
  fs.rmSync(path.join(directory, `${id}.request.json`), { force: true })
  return null
}

export const takeRequests = (stateDir) => {
  const directory = path.join(stateDir, REQUESTS)
  let names
  try { names = fs.readdirSync(directory) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  const found = []
  for (const name of names) {
    const match = /^([0-9a-f]{16})\.request\.json$/u.exec(name)
    if (!match) {
      // An answer nobody fetched, or a file a crash left.
      const info = fs.statSync(path.join(directory, name), { throwIfNoEntry: false })
      if (info && Date.now() - info.mtimeMs > 60 * 60_000) fs.rmSync(path.join(directory, name), { force: true })
      continue
    }
    const value = readJson(directory, name)
    fs.rmSync(path.join(directory, name), { force: true })
    if (value && REQUEST_KINDS.has(value.kind)) found.push({ ...value, answer: (result) => { try { writeJson(directory, `${match[1]}.answer.json`, result) } catch { /* no room: the command gives up by itself */ } } })
  }
  return found
}
