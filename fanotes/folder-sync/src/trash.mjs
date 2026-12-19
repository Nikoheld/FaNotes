import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FolderTrouble } from './errors.mjs'

/** Inside `.fanotes/trash`, which never syncs, in a folder of its own: FaNotes' own trash there is not touched. */
export const TRASH_PATH = path.join('.fanotes', 'trash', 'folder-sync')
const DAY = /^\d{4}-\d{2}-\d{2}$/u
const DAY_MS = 24 * 60 * 60_000

const dayOf = (at) => {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * The trash of the synced folder, on the same share, so moving a file there is a rename:
 *   .fanotes/trash/folder-sync/<date>/deleted/<path>    deleted on another device
 *   .fanotes/trash/folder-sync/<date>/replaced/<path>   the file as it was before the day's first new version from another device
 */
export const createTrash = ({ folder, io, days, now = () => Date.now() }) => {
  const base = path.join(folder, TRASH_PATH)
  const makeFolders = async (relativeDirectory) => {
    let cursor = folder
    for (const segment of relativeDirectory.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, segment)
      await io.run(() => fsp.mkdir(cursor, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error }))
    }
  }
  const exists = (target) => io.lstat(target).then(() => true, (error) => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error })
  const placeFor = async (kind, relative) => {
    const directory = path.join(TRASH_PATH, dayOf(now()), kind, path.dirname(relative))
    await makeFolders(directory)
    return path.join(folder, directory, path.basename(relative))
  }
  return {
    base,
    /** Moves the file away. Never over another file in the trash. */
    async moveIn(target) {
      const relative = path.relative(folder, target)
      const wanted = await placeFor('deleted', relative)
      const { dir, name, ext } = path.parse(wanted)
      for (let number = 1; number < 1000; number += 1) {
        const place = number === 1 ? wanted : path.join(dir, `${name} (${number})${ext}`)
        if (await exists(place)) continue
        await io.run(() => fsp.rename(target, place))
        return
      }
      throw new Error('No free name in the trash.')
    },
    /** Keeps the version that is about to be replaced, once per file and day, so a note that changes all day costs one copy. */
    async keepVersion(relative, size) {
      const place = await placeFor('replaced', relative.split('/').join(path.sep))
      if (await exists(place)) return
      const temporary = `${place}.${process.pid}.tmp`
      try {
        await io.transfer(size, () => fsp.copyFile(path.join(folder, ...relative.split('/')), temporary, fs.constants.COPYFILE_FICLONE))
        await io.run(() => fsp.rename(temporary, place))
      } catch (error) {
        if (!(error instanceof FolderTrouble)) await io.run(() => fsp.rm(temporary, { force: true })).catch(() => undefined)
        throw error
      }
    },
    /** Removes the day folders older than `days`. Both the name and the folder's own time must say so: one wrong clock deletes nothing. */
    async empty(beforeEach) {
      let names
      try { names = await io.run(() => fsp.readdir(base)) } catch (error) { if (error.code === 'ENOENT') return 0; throw error }
      let removed = 0
      for (const name of names) {
        if (!DAY.test(name)) continue
        const limit = now() - days * DAY_MS
        const day = new Date(`${name}T23:59:59`).getTime()
        if (!(day < limit)) continue
        const target = path.join(base, name)
        const info = await io.lstat(target)
        if (!info.isDirectory() || info.mtimeMs >= limit) continue
        await beforeEach()
        await io.run(() => fsp.rm(target, { recursive: true, force: true }), 10 * 60_000)
        removed += 1
      }
      return removed
    },
  }
}

/** What electron/sync.cjs kept under the state directory because the trash on the share could not take it. */
export const emptyKept = async (stateDir, days, now = Date.now()) => {
  const base = path.join(stateDir, 'sync', 'removed')
  const list = (directory) => fsp.readdir(directory).catch((error) => { if (error.code === 'ENOENT') return []; throw error })
  for (const vault of await list(base)) {
    for (const stamp of await list(path.join(base, vault))) {
      const target = path.join(base, vault, stamp)
      const info = await fsp.lstat(target)
      const at = Date.parse(stamp.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)$/u, '$1:$2:$3.$4'))
      if (Number.isFinite(at) && at < now - days * DAY_MS && info.mtimeMs < now - days * DAY_MS) await fsp.rm(target, { recursive: true, force: true })
    }
  }
}
