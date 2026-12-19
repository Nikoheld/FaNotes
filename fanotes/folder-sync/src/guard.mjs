import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FolderTrouble, UserError } from './errors.mjs'

/** A dot name inside `.fanotes/` never syncs on any client, so the marker exists in this one folder only. */
export const MARKER_PATH = path.join('.fanotes', '.folder-sync-marker.json')
export const ANCHOR_FILE = 'folder.json'

const unescapeMount = (value) => value.replace(/\\([0-7]{3})/gu, (_match, octal) => String.fromCharCode(Number.parseInt(octal, 8)))

/** The file system `folder` lies on, from /proc/self/mountinfo: the longest mount point above it, the last one mounted there. */
export const mountOf = (folder, mountinfo) => {
  let best = null
  for (const line of mountinfo.split('\n')) {
    const separator = line.indexOf(' - ')
    if (separator < 0) continue
    const point = unescapeMount(line.slice(0, separator).split(' ')[4] ?? '')
    const type = line.slice(separator + 3).split(' ')[0]
    if (point !== folder && !folder.startsWith(point === '/' ? '/' : `${point}/`)) continue
    if (!best || point.length >= best.point.length) best = { point, type }
  }
  return best
}

const mountProblem = (mount, config, anchor) => {
  if (!mount) return 'not-mounted'
  if (config.mount.required && mount.point === '/') return 'not-mounted'
  if (config.mount.types.length && !config.mount.types.includes(mount.type)) return 'wrong-file-system'
  if (anchor && mount.type !== anchor.fsType) return 'wrong-file-system'
  return null
}

const parseMarker = (text) => {
  try {
    const value = JSON.parse(text)
    return typeof value?.id === 'string' && value.id.length >= 32 ? { id: value.id, owner: typeof value.owner === 'string' ? value.owner : null } : null
  } catch { return null }
}

/**
 * Answers one question, before every cycle and again right before anything is written, removed, uploaded or deleted:
 * is this still the folder that was set up? It has to lie on the expected file system and hold the marker with the id
 * recorded at setup, and the marker has to name this state directory as the one that syncs the folder. An empty mount
 * point, another share or an empty new folder fails. Nothing is ever created here.
 */
export const createGuard = ({ config, anchor, io, readMounts = () => fsp.readFile('/proc/self/mountinfo', 'utf8') }) => {
  const marker = path.join(config.folder, MARKER_PATH)
  const look = async () => {
    // The marker first: the access makes an automount mount the share, and the mount table is right afterwards.
    let info
    let text = null
    try {
      info = await io.lstat(config.folder)
      text = await io.readText(marker)
    } catch (error) {
      if (error instanceof FolderTrouble) throw error
      if (!info) throw new FolderTrouble('folder-missing', error.code)
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw new FolderTrouble('io-error', error.code)
    }
    if (!info.isDirectory()) throw new FolderTrouble('folder-missing')
    const problem = mountProblem(mountOf(config.folder, await readMounts()), config, anchor)
    if (problem) throw new FolderTrouble(problem)
    if (text === null) throw new FolderTrouble('marker-missing')
    const found = parseMarker(text)
    if (found?.id !== anchor.markerId) throw new FolderTrouble('marker-mismatch')
    if (found.owner !== anchor.ownerId) throw new FolderTrouble('folder-taken-over')
  }
  let running = null
  let next = null
  return {
    /** Callers that ask while a look runs share the next one, which starts after they asked. */
    check() {
      if (!running) {
        running = look().finally(() => { running = null })
        return running
      }
      next ??= running.catch(() => undefined).then(() => {
        next = null
        running = look().finally(() => { running = null })
        return running
      })
      return next
    },
  }
}

export const readAnchor = (stateDir) => {
  let text
  try { text = fs.readFileSync(path.join(stateDir, ANCHOR_FILE), 'utf8') } catch (error) {
    if (error.code === 'ENOENT') throw new UserError('This folder is not set up yet. Run the "setup" command first.')
    throw error
  }
  const value = JSON.parse(text)
  if (typeof value?.markerId !== 'string' || typeof value.folder !== 'string' || typeof value.fsType !== 'string' || typeof value.ownerId !== 'string') throw new UserError('The record of the setup is damaged. Run "setup --adopt" again.')
  if (value.machine && machineId() && value.machine !== machineId()) throw new UserError('This state directory was set up on another computer. Two services on one folder would work against each other. If the other one is gone, run "setup --adopt" here.')
  return value
}

/** Tells a state directory that was copied to another computer. Only a hash is kept. */
const machineId = () => {
  try { return crypto.createHash('sha256').update(`fanotes-folder-sync\0${fs.readFileSync('/etc/machine-id', 'utf8').trim()}`).digest('hex').slice(0, 32) } catch { return null }
}

/**
 * The only place that writes the marker. The marker names the state directory that syncs the folder, so there is one at
 * a time: `adopt` hands the folder over to this one, and a service with another state directory pauses from then on.
 */
export const setUpFolder = async ({ config, adopt = false, writeState, readMounts = () => fsp.readFile('/proc/self/mountinfo', 'utf8') }) => {
  const info = await fsp.lstat(config.folder).catch((error) => { throw new UserError(`The folder cannot be opened (${error.code}). It has to exist and be mounted before the setup.`) })
  if (!info.isDirectory()) throw new UserError('The folder setting does not name a directory.')
  if (await fsp.realpath(config.folder) !== config.folder) throw new UserError('The folder setting leads through a symbolic link. Use the real path.')
  // The listing triggers an automount, before the mount table is read.
  await fsp.readdir(config.folder)
  const mount = mountOf(config.folder, await readMounts())
  const problem = mountProblem(mount, config, null)
  if (problem) throw new UserError(`The folder is not on the expected file system (${problem}${mount ? `, found ${mount.type}` : ''}). Mount the share first, or change "mount" in the config file.`)
  const marker = path.join(config.folder, MARKER_PATH)
  const existing = await fsp.readFile(marker, 'utf8').catch((error) => { if (error.code === 'ENOENT') return null; throw error })
  let markerId = existing === null ? null : parseMarker(existing)?.id ?? null
  if (existing !== null && !adopt) throw new UserError('This folder was set up before. If no other service syncs it, run "setup --adopt" to take it over.')
  if (existing === null && adopt) throw new UserError('This folder holds no marker to take over. Is the right share mounted? For a new folder run "setup" without --adopt.')
  if (existing !== null && !markerId) throw new UserError('The marker in the folder is damaged. Nothing was changed.')
  const isNew = !markerId
  markerId ??= crypto.randomBytes(32).toString('hex')
  const ownerId = crypto.randomBytes(16).toString('hex')
  const text = `${JSON.stringify({ v: 1, id: markerId, owner: ownerId, note: 'Marks this folder for the FaNotes folder sync. Do not delete or copy.' })}\n`
  await fsp.mkdir(path.dirname(marker), { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error })
  const temporary = isNew ? marker : `${marker}.${ownerId}.tmp`
  const handle = await fsp.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally { await handle.close() }
  if (!isNew) await fsp.rename(temporary, marker)
  writeState(ANCHOR_FILE, { v: 1, folder: config.folder, markerId, ownerId, machine: machineId(), fsType: mount.type, mountPoint: mount.point })
  return { fsType: mount.type }
}

/**
 * Once something is wrong with the folder, nothing more is done with it until the next look starts over. The engine
 * takes some errors for a problem of one file and goes on; behind this latch going on reaches neither the folder nor
 * the server.
 */
export const createLatch = (guard) => {
  let trouble = null
  const trip = (error) => {
    if (error instanceof FolderTrouble) trouble ??= error
    return error
  }
  return {
    trip,
    trouble: () => trouble,
    reset() { trouble = null },
    async check() {
      if (trouble) throw trouble
      try { return await guard.check() } catch (error) { throw trip(error) }
    },
  }
}
