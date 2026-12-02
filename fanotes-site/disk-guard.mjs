import { promises as fs } from 'node:fs'

// The data of every store (sync, shares, live relays) lives on a disk the host needs too. A write that would grow
// a store is refused while the disk has less free space than FANOTES_MIN_FREE_BYTES (default: 5 % of the disk,
// at most 20 GiB). Reading, deleting and replacing with smaller data keep working. statfs is asked at most every
// few seconds per directory.

const CACHE_MS = 5_000
const DEFAULT_CAP = 20 * 1024 * 1024 * 1024
const cache = new Map()

const minimumFree = (totalBytes) => {
  const configured = Number(process.env.FANOTES_MIN_FREE_BYTES)
  if (process.env.FANOTES_MIN_FREE_BYTES !== undefined && Number.isFinite(configured) && configured >= 0) return configured
  return Math.min(DEFAULT_CAP, Math.floor(totalBytes * 0.05))
}

/** Free and total bytes of the disk holding `path` (the nearest existing parent), or null when unknown. */
const diskSpace = async (path) => {
  let target = String(path)
  for (let depth = 0; depth < 32; depth += 1) {
    try {
      const stat = await fs.statfs(target)
      return { free: Number(stat.bavail) * Number(stat.bsize), total: Number(stat.blocks) * Number(stat.bsize) }
    } catch (error) {
      if (error?.code !== 'ENOENT') return null
      const parent = target.replace(/\/[^/]*\/?$/u, '') || '/'
      if (parent === target) return null
      target = parent
    }
  }
  return null
}

/** True while the disk of `path` keeps its reserve after `growBytes` more. Unknown disk space never blocks. */
export const diskHasRoom = async (path, growBytes = 0) => {
  const now = Date.now()
  let entry = cache.get(path)
  if (!entry || entry.at + CACHE_MS <= now) {
    entry = { at: now, space: await diskSpace(path) }
    cache.set(path, entry)
    if (cache.size > 64) cache.delete(cache.keys().next().value)
  }
  if (!entry.space) return true
  return entry.space.free - Math.max(0, Number(growBytes) || 0) >= minimumFree(entry.space.total)
}

// Upload bodies are written to a spool file before they are judged (a note of up to 256 MiB is never held in the
// heap). While a body arrives, its declared size is reserved here, so many large uploads at once cannot together
// take the disk. A spool, even one that will replace a note, must leave the smaller of half the reserve and 1 GiB.
// Replacing a note stays possible while the disk is inside its reserve; it only needs that much room on top.
const SPOOL_FLOOR_CAP = 1024 * 1024 * 1024
let spooling = 0

/**
 * Reserves `bytes` for an upload spool on the disk of `path`. Returns a release function, or null when the disk
 * cannot take the spool next to the uploads already arriving. Unknown disk space never blocks.
 */
export const reserveSpool = async (path, bytes) => {
  const size = Math.max(0, Number(bytes) || 0)
  const space = await diskSpace(path)
  if (space) {
    const floor = Math.min(SPOOL_FLOOR_CAP, Math.floor(minimumFree(space.total) / 2))
    if (space.free - spooling - size < floor) return null
  }
  spooling += size
  let released = false
  return () => {
    if (released) return
    released = true
    spooling = Math.max(0, spooling - size)
    // The spool is on the disk now (or deleted): the next check must see the disk as it is, not a cached answer.
    cache.clear()
  }
}

/** Bytes reserved by uploads that are still arriving (tests, diagnostics). */
export const spoolingBytes = () => spooling

export const resetDiskGuardForTests = () => {
  cache.clear()
  spooling = 0
}
