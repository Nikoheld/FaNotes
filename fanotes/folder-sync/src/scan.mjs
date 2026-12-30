import { hiddenEntry } from '../../electron/windowsNames.mjs'
import path from 'node:path'
import { FolderTrouble, isFileFault, MAX_FAULTY } from './errors.mjs'

const INTERNAL = '.fanotes'
/** Folders in `.fanotes/` that never sync. As SKIPPED_INTERNAL in electron/sync.cjs; not walked to save time. */
const LOCAL_INTERNAL = new Set(['history', 'tree-cache', 'trash', 'legacy-backup', 'linked-leftovers', 'fanote-migration.json'])
const MAX_DEPTH = 40
const MAX_FILES = 100_000
const PARALLEL = 8
const OWN_TEMP = /^\.fanotes-\d+\.[0-9a-f]{16}\.tmp$/u
const STALE_TEMP_MS = 60 * 60_000

const IGNORED_FILE = /^(?:~\$.*|\.~lock\..*|.*\.(?:part|partial|crdownload|tmp|temp|swp)|\.ds_store|\._.*|thumbs\.db|ehthumbs\.db|desktop\.ini)$/iu
const IGNORED_FOLDER = /^(?:@eadir|#recycle|@recycle|\$recycle\.bin|recycler|\.recycle|\.trash.*|system volume information|#snapshot|@snapshots?|\.snapshots?|\.zfs|lost\+found|@tmp|#tmp)$/iu

const patternOf = (text) => new RegExp(`^${text.replace(/[\\^$.|+()[\]{}]/gu, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`, 'iu')

/** Temporary and system files that programs and NAS systems leave in a shared folder. `extra`: names with * and ?. */
export const createIgnore = (extra = []) => {
  const patterns = extra.map(patternOf)
  return {
    file: (name) => IGNORED_FILE.test(name) || patterns.some((pattern) => pattern.test(name)),
    folder: (name) => IGNORED_FOLDER.test(name) || patterns.some((pattern) => pattern.test(name)),
  }
}

/**
 * Lists the folder: names, sizes and times, never contents. All or nothing: a directory that cannot be listed, for
 * whatever reason, ends the look with a FolderTrouble. A file that is listed but cannot be looked at (removed or
 * replaced at this very moment) is reported in `unclear`: present, but not settled; one that answers EIO is also in
 * `unreadable`, unless there are too many. `unsupported`: names that cannot be written down. `keep`: synced files whose names are
 * on the ignore list. `links`: symbolic links, which are never followed; `skipped`: what the ignore list left out.
 */
export const listFolder = async ({ folder, io, ignore, keep = [] }) => {
  const files = new Map()
  const unclear = new Set()
  const unreadable = new Set()
  const temporary = []
  const links = new Set()
  const skipped = []
  const unsupported = []
  let sawInternal = false
  const queue = [{ absolute: folder, logical: '', depth: 0 }]
  const pending = new Set()
  let failure = null

  const visitFile = async (absolute, relative) => {
    let info
    try { info = await io.lstat(absolute) } catch (error) {
      if (isFileFault(error) && unreadable.size + 1 < MAX_FAULTY) unreadable.add(relative)
      else if (error instanceof FolderTrouble) throw error
      unclear.add(relative)
      return
    }
    if (!info.isFile()) { unclear.add(relative); return }
    files.set(relative, { path: relative, size: info.size, mtimeMs: Math.round(info.mtimeMs), ctimeMs: Math.round(info.ctimeMs) })
    if (files.size > MAX_FILES) throw new FolderTrouble('too-many-files')
  }
  const visitFolder = async ({ absolute, logical, depth }) => {
    if (depth > MAX_DEPTH) throw new FolderTrouble('too-deep')
    let entries
    try { entries = await io.readdir(absolute) } catch (error) {
      if (error instanceof FolderTrouble) throw error
      throw new FolderTrouble('listing-incomplete', error.code)
    }
    for (const entry of entries) {
      const { name } = entry
      const relative = logical ? `${logical}/${name}` : name
      // A backslash is a separator for the sync; control characters cannot be shown. Such a file stays local.
      if (/[\\\0-\x1f]/u.test(name)) { unsupported.push(relative); continue }
      if (entry.isSymbolicLink()) { if (!hiddenEntry(name) && !ignore.file(name) && !ignore.folder(name)) links.add(relative); continue }
      if (entry.isDirectory()) {
        if (hiddenEntry(name) && !(depth === 0 && name === INTERNAL)) continue
        if (logical === INTERNAL && LOCAL_INTERNAL.has(name)) continue
        if (depth === 0 && name === INTERNAL) sawInternal = true
        if (ignore.folder(name)) { skipped.push(relative); continue }
        queue.push({ absolute: path.join(absolute, name), logical: relative, depth: depth + 1 })
        continue
      }
      if (OWN_TEMP.test(name)) { temporary.push(path.join(absolute, name)); continue }
      if (hiddenEntry(name)) continue
      if (ignore.file(name)) { skipped.push(relative); continue }
      if (!entry.isFile() && (entry.isFIFO() || entry.isSocket() || entry.isCharacterDevice() || entry.isBlockDevice())) continue
      queue.push({ absolute: path.join(absolute, name), logical: relative, depth: -1 })
    }
  }

  while ((queue.length || pending.size) && !failure) {
    while (queue.length && pending.size < PARALLEL) {
      const item = queue.pop()
      const work = (item.depth < 0 ? visitFile(item.absolute, item.logical) : visitFolder(item))
        .catch((error) => { failure ??= error })
        .finally(() => { pending.delete(work) })
      pending.add(work)
    }
    if (pending.size) await Promise.race(pending)
  }
  await Promise.all(pending)
  if (failure) throw failure
  // The marker lies in `.fanotes`: a listing of the top folder without it is not the whole listing.
  if (!sawInternal) throw new FolderTrouble('listing-incomplete')
  // Files another device put into the account under a name that is ignored here are looked at one by one: ignored
  // does not mean gone.
  for (const relative of keep) {
    if (files.has(relative) || unclear.has(relative)) continue
    const segments = relative.split('/')
    if (!ignore.file(segments.at(-1)) && !segments.slice(0, -1).some((segment) => ignore.folder(segment))) continue
    // A missing one ends up in `unclear`, never as gone.
    await visitFile(path.join(folder, ...segments), relative)
  }
  return { files, unclear, unreadable, temporary, unsupported, links, skipped }
}

/**
 * Remembers what the earlier looks saw. A file is settled when its size and times were the same in at least two looks
 * `settleMs` apart, or when they are what the sync recorded. A tracked file is gone when two such looks missed it.
 */
export const createTracker = ({ settleMs, now = () => performance.now(), tracked }) => {
  let seen = new Map()
  let missing = new Map()
  /** Written by the sync and missing at the very next look: path -> how often in a row. A share can lose a write. */
  const lost = new Map()
  let listing = null
  const temporarySince = new Map()
  const same = (left, right) => left.size === right.size && left.mtimeMs === right.mtimeMs && (left.ctimeMs === right.ctimeMs || !left.ctimeMs || !right.ctimeMs)
  /** Behind a symbolic link: the file may well exist, but this service does not look there. */
  const underLink = (relative, links = listing?.links) => {
    if (!links?.size) return false
    const segments = relative.split('/')
    return segments.some((_segment, index) => links.has(segments.slice(0, index + 1).join('/')))
  }
  const isSettled = (entry) => {
    const base = tracked()[entry.path]
    if (base && base.mtimeMs && base.size === entry.size && base.mtimeMs === entry.mtimeMs) return true
    const look = seen.get(entry.path)
    return Boolean(look) && (look.known || (look.looks >= 2 && now() - look.since >= settleMs))
  }
  return {
    record(result) {
      const at = now()
      const next = new Map()
      for (const [relative, entry] of result.files) {
        const last = seen.get(relative)
        next.set(relative, last && same(last, entry) ? { ...last, looks: last.looks + 1, unseen: false } : { size: entry.size, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs, since: at, looks: 1, known: false })
      }
      for (const relative of lost.keys()) if (result.files.has(relative) || !(relative in tracked())) lost.delete(relative)
      for (const [relative, look] of seen) {
        if (look.unseen && !result.files.has(relative) && !result.unclear.has(relative) && !underLink(relative, result.links)) lost.set(relative, (lost.get(relative) ?? 0) + 1)
      }
      seen = next
      const gone = new Map()
      for (const relative of Object.keys(tracked())) {
        if (result.files.has(relative) || result.unclear.has(relative) || underLink(relative, result.links)) continue
        const last = missing.get(relative)
        gone.set(relative, last ? { since: last.since, looks: last.looks + 1 } : { since: at, looks: 1 })
      }
      missing = gone
      listing = { ...result, at }
    },
    listing: () => listing,
    underLink: (relative) => underLink(relative),
    /** Written by the sync itself and not changed since. */
    isOwn: (entry) => { const look = seen.get(entry.path); return Boolean(look?.known) && same(look, entry) },
    forget() { listing = null },
    entry: (relative) => listing?.files.get(relative) ?? null,
    isSettled,
    unsettled() {
      if (!listing) return []
      return [...[...listing.unclear].filter((relative) => !listing.unreadable.has(relative)), ...[...listing.files.values()].filter((entry) => !isSettled(entry)).map((entry) => entry.path)]
    },
    /** The sync wrote this file itself: it is known, whatever the next look says about its times. */
    wrote(entry) {
      seen.set(entry.path, { size: entry.size, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs, since: now(), looks: 1, known: true, unseen: true })
      missing.delete(entry.path)
      listing?.files.set(entry.path, entry)
      listing?.unclear.delete(entry.path)
    },
    removed(relative) {
      seen.delete(relative)
      listing?.files.delete(relative)
    },
    /** True when the file was missing in at least two looks, the first one `settleMs` ago. */
    isGone(relative) {
      const look = missing.get(relative)
      return Boolean(look) && look.looks >= 2 && now() - look.since >= settleMs
    },
    lostTimes: (relative) => lost.get(relative) ?? 0,
    isMissing: (relative) => missing.has(relative),
    missingCount: () => missing.size,
    /** Temporary files of a write that a crash cut off: the same name seen for an hour. */
    staleTemporary() {
      const at = now()
      const names = new Set(listing?.temporary ?? [])
      for (const name of temporarySince.keys()) if (!names.has(name)) temporarySince.delete(name)
      for (const name of names) if (!temporarySince.has(name)) temporarySince.set(name, at)
      return [...names].filter((name) => at - temporarySince.get(name) >= STALE_TEMP_MS)
    },
  }
}
