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

export const resetDiskGuardForTests = () => cache.clear()
