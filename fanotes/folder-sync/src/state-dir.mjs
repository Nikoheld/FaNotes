import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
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
}

export const readJson = (stateDir, name) => {
  try { return JSON.parse(fs.readFileSync(path.join(stateDir, name), 'utf8')) } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

/**
 * One process per state directory and per synced folder. The lock is an abstract Unix socket: the kernel gives the
 * name to one process and takes it back when that process ends, however it ends, so there is no stale lock file.
 * Nobody can talk to it; connections are closed at once. Resolves to null when another process holds it.
 */
export const takeLock = async (...names) => {
  const servers = []
  const release = () => { for (const server of servers) server.close() }
  for (const name of names) {
    const id = crypto.createHash('sha256').update(`fanotes-folder-sync\0${process.geteuid()}\0${name}`).digest('hex')
    const server = net.createServer((socket) => socket.destroy())
    const taken = await new Promise((resolve, reject) => {
      server.once('error', (error) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)))
      server.listen({ path: `\0fanotes-folder-sync-${id}` }, () => resolve(true))
    })
    if (!taken) { release(); return null }
    server.unref()
    servers.push(server)
  }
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
    if (value && REQUEST_KINDS.has(value.kind)) found.push({ ...value, answer: (result) => writeJson(directory, `${match[1]}.answer.json`, result) })
  }
  return found
}
