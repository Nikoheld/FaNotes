// Copy the FaNotes sync store without reading the notes. The blobs are already
// ciphertext. A backup is a directory of those bytes, and rotation never deletes
// the newest copy. Restore refuses to write onto the live store.
//
// Every backup is a whole directory of its own, but a note body that is the same as in the newest finished backup is a hard
// link to that file, so a night costs what changed. The rules that keep this safe:
// - A link is only ever made between two files of the backup folder, never to a file of the live store.
// - Only bodies are linked: the server never changes them in place, it renames a new file over them. Tables and logs
//   (*.json, changes.jsonl) are changed in place, so they, and everything not known to be a body, are always copied.
// - "The same" means the same bytes: both files are read and hashed in this run. Times are not looked at, and a hash from the
//   list (`<stamp>.manifest`) never replaces reading the file. The list only tells a damaged file from a changed one.
// - A file of a finished backup is never opened for writing and never gets another mode, owner or time. A changed file is a
//   new file. Restore always copies.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, link, lstat, mkdir, open, readFile, readdir, readlink, rename, rm, stat, statfs, symlink } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const STAMP = /^\d{8}T\d{6}Z$/u
// A copy in progress. Never counted by retention or the backup status (STAMP does not match it).
const PARTIAL = /^\d{8}T\d{6}Z\.partial(?:\.old)?$/u
/** Paths, sizes and hashes of a finished backup. It lies beside the folder, so a restore never carries it into a store. */
const MANIFEST = /^(\d{8}T\d{6}Z)\.manifest(?:\.tmp)?$/u
/** Bodies: written once under a temporary name and only ever replaced by another file. */
const BODY = /(?:^|\/)(?:blobs|(?:revisions|held|quarantine)\/[^/]+)\/[^/]+$/u
const NOT_A_BODY = /\.(?:json|jsonl|tmp|upload|part)$/u
const LINK_TMP = '.link-tmp'
const LOCK = '.lock'
/** Left free on the disk by a backup. The server stops taking uploads much earlier, but a backup should still run then. */
const RESERVE_BYTES = 2 * 1024 ** 3
const CHUNK = 1024 * 1024
/** How often a folder is looked at again when its table changed while it was copied. */
const TABLE_ROUNDS = 5

export const isBody = (path) => BODY.test(path) && !NOT_A_BODY.test(path)

export const backupStamp = (date = new Date()) => date.toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z')

const inside = (root, target) => {
  const base = resolve(root)
  const path = resolve(target)
  return path === base || path.startsWith(`${base}${sep}`)
}

export const listBackups = async (dest) => {
  let names = []
  try { names = await readdir(dest) } catch (error) { if (error?.code === 'ENOENT') return []; throw error }
  return names.filter((name) => STAMP.test(name)).sort()
}

/** Interrupted copies left behind by earlier runs. */
export const listPartials = async (dest) => {
  let names = []
  try { names = await readdir(dest) } catch (error) { if (error?.code === 'ENOENT') return []; throw error }
  return names.filter((name) => PARTIAL.test(name)).sort()
}

/** Filesystem errors include absolute paths. Callers log the message, so the path stays out of it. */
const hidePath = async (action, label) => {
  try {
    return await action()
  } catch (error) {
    if (typeof error?.code !== 'string') throw error
    const code = /^[A-Z][A-Z0-9_]{0,23}$/u.test(error.code) ? error.code : 'failed'
    throw new Error(`${label} (${code}).`)
  }
}

const measure = async (root, each) => {
  let files = 0
  let bytes = 0
  const walk = async (dir, prefix) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error) => (each && prefix && error?.code === 'ENOENT' ? [] : Promise.reject(error)))
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) { await walk(path, `${prefix}${entry.name}/`); continue }
      if (!entry.isFile()) continue
      // Deleted between the listing and here: it is not part of the store any more.
      const info = await lstat(path).catch((error) => (each && error?.code === 'ENOENT' ? null : Promise.reject(error)))
      if (!info) continue
      files += 1
      bytes += info.size
      await each?.(`${prefix}${entry.name}`, info)
    }
  }
  await walk(root, '')
  return { files, bytes }
}

const READ = constants.O_RDONLY | constants.O_NOFOLLOW
const gone = (error) => (error?.code === 'ENOENT' ? null : Promise.reject(error))
const inode = (info) => `${info.dev}:${info.ino}`

/** Reads an open file from its start and hands every piece on. Returns how many bytes there were. */
const readAll = async (handle, buffer, each) => {
  let position = 0
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
    if (!bytesRead) return position
    await each(buffer.subarray(0, bytesRead), position)
    position += bytesRead
  }
}
const hashOf = async (handle, buffer) => {
  const hash = createHash('sha256')
  const size = await readAll(handle, buffer, (piece) => { hash.update(piece) })
  return { size, hash: hash.digest('hex') }
}
const hashFile = async (path, buffer) => {
  const handle = await open(path, READ)
  try {
    const info = await handle.stat()
    return { info, ...await hashOf(handle, buffer) }
  } finally { await handle.close() }
}

/** Everything written so far is on the disk before a name says that it is complete. */
const syncDisk = async (path) => {
  const run = promisify(execFile)
  try { await run('sync', ['-f', path]) } catch { await run('sync') }
}

const writeManifest = async (path, files) => {
  const handle = await open(path, 'wx', 0o600)
  const hash = createHash('sha256')
  try {
    let lines = ''
    const flush = async () => { hash.update(lines); await handle.write(lines); lines = '' }
    for (const [p, { size: s, hash: h }] of files) {
      lines += `${JSON.stringify({ p, s, h })}\n`
      if (lines.length > CHUNK) await flush()
    }
    await flush()
    await handle.write(`${JSON.stringify({ files: files.size, sha256: hash.digest('hex') })}\n`)
    await handle.sync()
  } finally { await handle.close() }
}

/** The list of a backup, or null: made before there were lists, or the list itself is damaged. */
export const readManifest = async (backup) => {
  const text = await readFile(`${backup}.manifest`, 'utf8').catch(() => null)
  if (text === null) return null
  try {
    const cut = text.lastIndexOf('\n', text.length - 2) + 1
    const end = JSON.parse(text.slice(cut))
    if (end.sha256 !== createHash('sha256').update(text.slice(0, cut)).digest('hex')) return null
    const files = new Map(text.slice(0, cut).split('\n').filter(Boolean).map((line) => { const { p, s, h } = JSON.parse(line); return [p, { size: s, hash: h }] }))
    return files.size === end.files ? files : null
  } catch { return null }
}

const startOf = async (pid) => (await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')).split(') ').at(-1).split(' ')[19] ?? ''
/** One run at a time: a rotation or a second backup must not meet a run that makes links. A lock whose process is gone does not count. */
const withLock = async (dest, action) => {
  const path = join(dest, LOCK)
  const mine = `${process.pid} ${await startOf(process.pid)}`
  for (let attempt = 0; ; attempt += 1) {
    try {
      const handle = await open(path, 'wx', 0o600)
      try { await handle.write(mine) } finally { await handle.close() }
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      const [pid, start] = (await readFile(path, 'utf8').catch(() => '')).split(' ')
      const age = Date.now() - ((await stat(path).catch(gone))?.mtimeMs ?? 0)
      const alive = pid ? Boolean(start) && await startOf(pid) === start : age < 60_000
      if (alive || attempt > 2) throw new Error('Eine andere Sicherung läuft gerade.')
      await rm(path, { force: true })
    }
  }
  try { return await action() } finally { await rm(path, { force: true }) }
}

const freeOn = async (path) => { const disk = await statfs(path); return Number(disk.bavail) * Number(disk.bsize) }
const onDisk = (size) => Math.ceil(size / 4096) * 4096

/** The newest finished backup as a source of links. Every file is read before it is used, and at the end all others of its list. */
const openPrevious = async (path, buffer) => {
  const manifest = path ? await readManifest(path) : null
  const byHash = new Map()
  const sizes = new Set()
  for (const [name, entry] of manifest ?? []) if (isBody(name)) { byHash.set(entry.hash, name); sizes.add(entry.size) }
  const looked = new Map()
  const damaged = new Set()
  const look = async (name) => {
    if (looked.has(name)) return looked.get(name)
    // An unreadable file of an old backup is damage to report, not a reason to have no backup tonight.
    let found = null
    let failed = false
    try { found = await hashFile(join(path, name), buffer) } catch (error) { failed = error?.code !== 'ENOENT' }
    const listed = manifest?.get(name)
    if (failed || (listed && (found?.size !== listed.size || found.hash !== listed.hash))) { damaged.add(name); found = null }
    const result = found && { hash: found.hash, size: found.size, mode: found.info.mode, inode: inode(found.info) }
    looked.set(name, result)
    return result
  }
  return {
    path, listed: Boolean(manifest), damaged, look,
    /** Could a body of this size be in there? Only sizes: nothing is decided here but whether reading is worth it. */
    async mayHold(name, size) {
      if (!path) return false
      return sizes.has(size) || (await lstat(join(path, name)).catch(() => null))?.size === size
    },
    /** A readable, undamaged file with exactly this content: at the same place, or (an old version that moved to `revisions`) elsewhere. */
    async holding(name, hash, mode) {
      for (const candidate of new Set([name, byHash.get(hash)])) {
        const found = candidate && await look(candidate)
        if (found && found.hash === hash && (found.mode & 0o7777) === (mode & 0o7777)) return { name: candidate, inode: found.inode }
      }
      return null
    },
    async lookAtRest() { for (const name of manifest?.keys() ?? []) await look(name) },
  }
}

/** One run over the store. `write: false` reads and compares everything the same way, and only counts. */
const copyStore = async ({ from, to, previous, live, write, linkFile, room }) => {
  const buffer = Buffer.allocUnsafe(CHUNK)
  const files = new Map()
  const seen = new Map()
  /** The pass that met a file last: after a second pass, what it did not meet is gone from the store. */
  const met = new Map()
  let pass = 0
  const count = { linked: 0, linkedBytes: 0, copied: 0, copiedBytes: 0, busyFolders: 0 }
  let mayLink = true
  // Whether a live file was replaced or written to during this run. Never used to compare it with a backup.
  const mark = (info) => `${info.ino}:${info.size}:${info.mtimeNs}`

  const forget = async (name) => {
    const had = files.get(name)
    if (!had) return
    count[had.linked ? 'linked' : 'copied'] -= 1
    count[had.linked ? 'linkedBytes' : 'copiedBytes'] -= had.size
    for (const map of [files, seen, met]) map.delete(name)
    if (write) await rm(join(to, name))
  }

  const copyFile = async (name) => {
    let input
    try { input = await open(join(from, name), READ) } catch (error) {
      // Deleted between the listing and here.
      if (error?.code === 'ENOENT') { await forget(name); return }
      throw error
    }
    try {
      const info = await input.stat({ bigint: true })
      if (seen.get(name) === mark(info)) { met.set(name, pass); return }
      await forget(name)
      met.set(name, pass)
      const mode = Number(info.mode) & 0o7777
      const target = join(to, name)
      const size = Number(info.size)
      if (isBody(name) && mayLink && await previous.mayHold(name, size)) {
        const now = await hashOf(input, buffer)
        const same = await previous.holding(name, now.hash, mode)
        // A backup file that is the live file itself (a copy made with links by hand) is no copy.
        if (same && !live.has(same.inode)) {
          let linked = !write
          if (write) {
            try {
              await linkFile(join(previous.path, same.name), target)
              linked = true
            } catch (error) {
              // Not possible here at all, or (another owner, too many names) not for this file: it is copied.
              if (['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error?.code)) mayLink = false
              else if (!['EPERM', 'EMLINK'].includes(error?.code)) throw error
            }
            if (linked && inode(await lstat(target)) !== same.inode) throw new Error('Sicherung unvollständig (eine Datei hat sich geändert).')
          }
          if (linked) {
            files.set(name, { size: now.size, hash: now.hash, linked: true })
            seen.set(name, mark(info))
            count.linked += 1
            count.linkedBytes += now.size
            return
          }
        }
      }
      let done
      if (write) {
        await room(size)
        const hash = createHash('sha256')
        const output = await open(target, 'wx', 0o600)
        try {
          const written = await readAll(input, buffer, async (piece, position) => {
            hash.update(piece)
            for (let at = 0; at < piece.length;) at += (await output.write(piece, at, piece.length - at, position + at)).bytesWritten
          })
          // This file is new and has one name only.
          await output.chmod(mode)
          done = { size: written, hash: hash.digest('hex') }
        } finally { await output.close() }
      } else done = { size, hash: '' }
      files.set(name, { ...done, linked: false })
      seen.set(name, mark(info))
      count.copied += 1
      count.copiedBytes += done.size
    } finally { await input.close() }
  }

  const copyFolder = async (prefix, again = false) => {
    const here = join(from, prefix)
    if (write) {
      const info = await stat(here)
      await room(0)
      await mkdir(join(to, prefix), { recursive: true, mode: (info.mode & 0o777) | 0o700 })
    }
    const tableMarks = async () => (await Promise.all((await readdir(here, { withFileTypes: true })).filter((entry) => entry.isFile() && /\.jsonl?$/u.test(entry.name))
      .map(async (entry) => { const info = await lstat(join(here, entry.name), { bigint: true }).catch(gone); return info ? `${entry.name}:${mark(info)}` : '' }))).sort().join('|')
    for (let round = 1; ; round += 1) {
      const before = await tableMarks()
      const entries = await readdir(here, { withFileTypes: true })
      if (round > 1) { again = true; pass += 1 }
      const thisPass = pass
      // Tables first: the bodies they name are there then, or the table changes and the folder is looked at again.
      for (const entry of entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()))) {
        const name = `${prefix}${entry.name}`
        if (entry.isDirectory()) {
          try { await copyFolder(`${name}/`, again) } catch (error) {
            if (error?.code !== 'ENOENT' || await lstat(join(from, name)).catch(gone)) throw error
            for (const file of [...files.keys()]) if (file.startsWith(`${name}/`)) await forget(file)
          }
        } else if (entry.isSymbolicLink()) {
          if (write && !again) await symlink(resolve(here, await readlink(join(from, name))), join(to, name))
        } else if (entry.isFile()) await copyFile(name)
        else throw new Error('Sicherung unvollständig (keine gewöhnliche Datei).')
      }
      if (round > 1) for (const name of [...files.keys()]) if (name.startsWith(prefix) && met.get(name) < thisPass) await forget(name)
      if (before === await tableMarks()) return
      if (round >= TABLE_ROUNDS) { count.busyFolders += 1; return }
    }
  }
  await copyFolder('')
  return { files, count }
}

/** A finished backup loses its name first, so one that is half deleted never counts. Only names go: files linked from other days stay. */
const dropBackup = async (into, name, suffix = '.partial') => {
  await rename(resolve(into, name), resolve(into, `${name}${suffix}`))
  await rm(resolve(into, `${name}.manifest`), { force: true })
  await rm(resolve(into, `${name}${suffix}`), { recursive: true, force: true })
}

const clean = async (into) => {
  for (const name of await listPartials(into)) await rm(resolve(into, name), { recursive: true, force: true })
  await rm(join(into, LINK_TMP), { force: true })
  const names = await readdir(into)
  for (const name of names) {
    const stamp = MANIFEST.exec(name)?.[1]
    if (stamp && (name.endsWith('.tmp') || !names.includes(stamp))) await rm(join(into, name), { force: true })
  }
}

export const runBackup = async ({ source, dest, keep = 7, dryRun = false, now = new Date(), reserve = RESERVE_BYTES, linkFile = link, free = freeOn, flush = syncDisk } = {}) => {
  const from = resolve(source || '')
  const into = resolve(dest || '')
  if (!from || !into || from === into || inside(from, into) || inside(into, from)) {
    throw new Error('Die Sicherung braucht getrennte Verzeichnisse.')
  }
  const sourceStat = await stat(from)
  if (!sourceStat.isDirectory()) throw new Error('Die Sync-Daten sind kein Verzeichnis.')
  const stamp = backupStamp(now)
  const run = async () => {
    if (!dryRun) await clean(into)
    const existing = await listBackups(into)
    const names = existing.includes(stamp) ? existing : [...existing, stamp]
    const remove = names.slice(0, Math.max(0, names.length - keep)).filter((name) => name !== names.at(-1))
    const last = existing.at(-1)
    const previous = await openPrevious(last ? resolve(into, last) : null, Buffer.allocUnsafe(CHUNK))
    const live = new Set()
    let needed = 0
    const measured = await measure(from, async (name, info) => {
      live.add(inode(info))
      if (!isBody(name) || !await previous.mayHold(name, info.size)) needed += onDisk(info.size)
    })
    const room = async (size) => {
      if (await free(into) - 4096 - onDisk(size) < reserve) throw new Error('Sicherung unvollständig (zu wenig freier Speicherplatz).')
    }
    const partial = resolve(into, `${stamp}.partial`)
    // What is surely new has to fit before anything is written, and every further file before it is copied.
    if (!dryRun) await room(needed)
    let done
    try {
      done = await copyStore({ from, to: partial, previous, live, write: !dryRun, linkFile, room })
      await previous.lookAtRest()
      if (!dryRun) {
        await writeManifest(resolve(into, `${stamp}.manifest.tmp`), done.files)
        await flush(partial)
        // (A second run in the same second replaces the first one.)
        if (existing.includes(stamp)) await dropBackup(into, stamp, '.partial.old')
        await rename(resolve(into, `${stamp}.manifest.tmp`), resolve(into, `${stamp}.manifest`))
        // Copied under a name no reader counts as a backup; only a finished copy gets its stamp.
        await rename(partial, resolve(into, stamp))
        await flush(into)
      }
    } catch (error) {
      if (!dryRun) {
        await rm(partial, { recursive: true, force: true }).catch(() => {})
        await rm(resolve(into, `${stamp}.manifest.tmp`), { force: true }).catch(() => {})
      }
      throw error
    }
    if (!dryRun) for (const name of remove) await dropBackup(into, name)
    return {
      stamp, ...measured, ...done.count, kept: names.length - remove.length, remove, dryRun,
      ...(last ? { linkedTo: last, checkedByList: previous.listed } : {}), damaged: previous.damaged.size,
    }
  }
  return hidePath(async () => {
    if (dryRun) return run()
    await mkdir(into, { recursive: true, mode: 0o700 })
    return withLock(into, run)
  }, 'Sicherung unvollständig')
}

export const restoreBackup = async ({ archive, dest, dryRun = false } = {}) => {
  const from = resolve(archive || '')
  const into = resolve(dest || '')
  const live = resolve(process.env.FANOTES_SYNC_DIR || '/var/lib/fanotes-sync')
  if (!from || !into || into === live || inside(live, into) || inside(from, into)) {
    throw new Error('Die Wiederherstellung schreibt nicht auf den laufenden Sync-Speicher.')
  }
  const archiveStat = await stat(from)
  if (!archiveStat.isDirectory()) throw new Error('Die Sicherung ist kein Verzeichnis.')
  const measured = await hidePath(() => measure(from), 'Wiederherstellung unvollständig')
  let occupied = false
  try {
    occupied = (await readdir(into)).length > 0
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (occupied) throw new Error('Das Ziel ist nicht leer.')
  if (!dryRun) {
    await hidePath(async () => {
      await mkdir(into, { recursive: true, mode: 0o700 })
      // Always new files: the backup shares its files between days, and the restored store is written to.
      await cp(from, into, { recursive: true, verbatimSymlinks: false })
    }, 'Wiederherstellung unvollständig')
  }
  // What was restored (or would be) against the list of that night. Damaged files are restored too, and counted.
  const list = await readManifest(from)
  const damaged = list ? await hidePath(() => differing(dryRun ? from : into, list), 'Wiederherstellung unvollständig') : []
  return { ...measured, dryRun, checkedByList: Boolean(list), damaged: damaged.length }
}

/** The files of a list that are missing below `root`, cannot be read or hold something else. `known`: hashes by inode. */
const differing = async (root, list, known = new Map()) => {
  const buffer = Buffer.allocUnsafe(CHUNK)
  const found = []
  for (const [name, wanted] of list) {
    try {
      const at = inode(await lstat(join(root, name)))
      if (!known.has(at)) known.set(at, await hashFile(join(root, name), buffer))
      const { size, hash } = known.get(at)
      if (size !== wanted.size || hash !== wanted.hash) found.push(name)
    } catch { found.push(name) }
  }
  return found
}

/** Reads every finished backup and compares it with its list. A file that several days share is read once. */
export const checkBackups = async ({ dest, names = false } = {}) => {
  const into = resolve(dest || '')
  return hidePath(async () => {
    const known = new Map()
    const backups = []
    for (const stamp of await listBackups(into)) {
      const list = await readManifest(join(into, stamp))
      const damaged = list ? await differing(join(into, stamp), list, known) : []
      backups.push({ stamp, list: Boolean(list), files: list?.size ?? null, damaged: damaged.length, ...(names ? { names: damaged } : {}) })
    }
    return { backups, damaged: backups.reduce((sum, backup) => sum + backup.damaged, 0) }
  }, 'Prüfung unvollständig')
}

const sameBytes = async (left, right, buffers) => {
  const a = await open(left, READ)
  try {
    const b = await open(right, READ)
    try {
      for (let position = 0; ;) {
        const [one, two] = await Promise.all([a.read(buffers[0], 0, CHUNK, position), b.read(buffers[1], 0, CHUNK, position)])
        // A short read of one side only: go on with what both have.
        const size = Math.min(one.bytesRead, two.bytesRead)
        if (!size) return one.bytesRead === two.bytesRead
        if (buffers[0].compare(buffers[1], 0, size, 0, size)) return false
        position += size
      }
    } finally { await b.close() }
  } finally { await a.close() }
}

/**
 * Links bodies that finished backups hold more than once at the same place, as the full copies of earlier versions do.
 * Every pair is compared byte for byte right before the replacement; the replacement is a link under another name and one
 * rename, so the file is there at every moment. Only files with the same owner, group and mode. No day and no file goes.
 */
export const linkBackups = async ({ dest, dryRun = false, flush = syncDisk } = {}) => {
  const into = resolve(dest || '')
  const run = async () => {
    if (!dryRun) await clean(into)
    const stamps = await listBackups(into)
    const places = new Map()
    for (const [day, stamp] of stamps.entries()) {
      await measure(join(into, stamp), (name) => {
        if (!isBody(name)) return
        if (places.has(name)) places.get(name).push(day)
        else places.set(name, [day])
      })
    }
    const buffers = [Buffer.allocUnsafe(CHUNK), Buffer.allocUnsafe(CHUNK)]
    const result = { backups: stamps.length, bodies: 0, alreadyLinked: 0, linked: 0, freedBytes: 0, otherOwnerOrMode: 0, dryRun }
    const temporary = join(into, LINK_TMP)
    if (!dryRun) await flush(into)
    for (const [name, days] of places) {
      const kept = []
      const namesLeft = new Map()
      for (const day of days) {
        const path = join(into, stamps[day], name)
        const info = await lstat(path)
        const id = inode(info)
        result.bodies += 1
        if (!namesLeft.has(id)) namesLeft.set(id, info.nlink)
        if (kept.some((one) => one.id === id)) { result.alreadyLinked += 1; continue }
        let match = null
        let other = false
        for (const one of kept) {
          if (one.info.size !== info.size || !await sameBytes(one.path, path, buffers)) continue
          if (one.info.uid === info.uid && one.info.gid === info.gid && one.info.mode === info.mode) { match = one; break }
          other = true
        }
        if (!match) { if (other) result.otherOwnerOrMode += 1; kept.push({ id, path, info }); continue }
        if (!dryRun) {
          await link(match.path, temporary)
          if (inode(await lstat(temporary)) !== match.id || inode(await lstat(path)) !== id) throw new Error('Verknüpfen abgebrochen (eine Datei hat sich geändert).')
          await rename(temporary, path)
        }
        result.linked += 1
        namesLeft.set(id, namesLeft.get(id) - 1)
        if (!namesLeft.get(id)) result.freedBytes += onDisk(info.size)
      }
    }
    if (!dryRun) await flush(into)
    return result
  }
  return hidePath(async () => (dryRun ? run() : withLock(into, run)), 'Verknüpfen unvollständig')
}

const usage = () => {
  process.stderr.write(`usage: sync-backup.mjs backup [--dry-run] [--source dir] [--dest dir] [--keep n]
       sync-backup.mjs restore --archive dir --dest dir [--dry-run]
       sync-backup.mjs check [--dest dir] [--names]     read every backup and compare it with its list
       sync-backup.mjs link [--dest dir] [--dry-run]    link equal files of finished backups, or only count them
`)
  process.exit(2)
}

const flag = (args, name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : ''
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const command = args[0]
  const dryRun = args.includes('--dry-run')
  try {
    const result = command === 'backup'
      ? await runBackup({
        source: flag(args, '--source') || process.env.FANOTES_SYNC_DIR || '/var/lib/fanotes-sync',
        dest: flag(args, '--dest') || process.env.FANOTES_SYNC_BACKUP_DIR || '/var/lib/fanotes-sync-backups',
        keep: Number(flag(args, '--keep') || 7),
        dryRun,
      })
      : command === 'restore'
        ? await restoreBackup({ archive: flag(args, '--archive'), dest: flag(args, '--dest'), dryRun })
        : command === 'check' || command === 'link'
          ? await (command === 'check' ? checkBackups : linkBackups)({ dest: flag(args, '--dest') || process.env.FANOTES_SYNC_BACKUP_DIR || '/var/lib/fanotes-sync-backups', names: args.includes('--names'), dryRun })
          : usage()
    process.stdout.write(`${JSON.stringify(result)}\n`)
    if (result.damaged) {
      process.stderr.write(`${result.damaged} damaged file(s) in ${command === 'backup' ? `backup ${result.linkedTo}; tonight's backup has its own good copy of what the store still holds` : 'the backup'}. Names: sync-backup.mjs check --names\n`)
      if (command !== 'backup') process.exitCode = 3
    }
  } catch (error) {
    process.stderr.write(`${error?.message || 'backup failed'}\n`)
    process.exit(1)
  }
}
