import fsp from 'node:fs/promises'
import path from 'node:path'
import hostModule from '../../electron/sync.cjs'
import { FolderTrouble, isFileFault, isShareError, MAX_FAULTY, shareTrouble, stateTrouble } from './errors.mjs'
import { OPEN_ELSEWHERE } from './readiness.mjs'
import { listFolder } from './scan.mjs'
import { strictSecrets } from './secrets.mjs'

const { createSyncHost, resolveInside } = hostModule
/** So many files in a row that cannot be written: that is the share (its rights, its state), not the files. */
const MAX_REFUSED_WRITES = 20
/** A listing this old is made again when the engine asks for one. */
const LISTING_MS = 60_000

/** Not an error code of the file system: the file is there, and only this one cannot be reached. */
const unreadable = () => Object.assign(new Error('The file cannot be read or written (input/output error).'), { code: 'unreadable' })
const stale = (relative) => new Error(`SYNC_STALE: ${relative} changed since it was read.`)

/**
 * The desktop's sync host (electron/sync.cjs) on a folder that can go away at any moment and that other people write
 * to. The host does the work: confined paths, compare-and-swap, temporary file and rename, sealed secrets, state. Around
 * every call on the folder this adds the guard (is this still the folder that was set up?), deadlines, and the memory of
 * what the last looks saw, so a file that is still being copied is neither read, replaced nor taken for missing.
 */
export const createFolderHost = ({ config, guard, io, tracker, trash, ignore, readiness, safeStorage, state, counters }) => {
  /** Files the engine must leave alone now: waiting for the conversion, or for room in the account. */
  const withheld = new Map()
  const removing = new Set()
  const before = new Map()
  let refused = 0

  /** Synced files that cannot be reached because a folder above them was replaced by a link or a file. */
  const blocked = new Set()
  /** Files that answered EIO since `newRound`. */
  const faulty = new Set()

  const inner = strictSecrets(createSyncHost({
    vaultRoot: async () => config.folder,
    userDataDirectory: config.stateDir,
    safeStorage,
    keyringReady: async () => true,
    trashItem: (target) => trash.moveIn(target),
    // Names: the share belongs to Windows and Mac users too.
    platform: config.windowsNames ? 'win32' : 'linux',
    beforeReplace: async (_root, relative) => {
      if (!config.keepReplaced || removing.has(relative) || relative.startsWith('.fanotes/')) return
      const size = before.get(relative)?.size ?? 0
      if (size) await trash.keepVersion(relative, size)
    },
    beforeRename: async (_root, relative) => {
      // The new bytes took a while to write. Is the folder still there, and is the old file still the one compared?
      await guard.check()
      const then = before.get(relative) ?? null
      const now = await statOf(relative)
      if (then === null ? now !== null : !now || now.size !== then.size || now.mtimeMs !== then.mtimeMs || now.ctimeMs !== then.ctimeMs) throw stale(relative)
    },
  }), config, safeStorage)

  const absolute = (relative) => path.join(config.folder, ...relative.split('/'))
  const statOf = async (relative) => {
    try {
      const info = await io.lstat(absolute(relative))
      return { size: info.size, mtimeMs: Math.round(info.mtimeMs), ctimeMs: Math.round(info.ctimeMs), file: info.isFile() }
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
      throw error
    }
  }

  const list = () => {
    const tracked = state.tracked()
    const ignored = (relative) => {
      const segments = relative.split('/')
      return ignore.file(segments.at(-1)) || segments.slice(0, -1).some((segment) => ignore.folder(segment))
    }
    return listFolder({ folder: config.folder, io, ignore, keep: Object.keys(tracked).filter(ignored) })
  }

  /** After EIO on one file or one step: fails unless the marker and a whole new listing are fine. */
  const confirmShare = async (name, error) => {
    if (!isFileFault(error) || guard.trouble()) throw error
    faulty.add(name)
    if (faulty.size >= MAX_FAULTY) throw error
    await guard.check()
    await list()
    await guard.check()
  }

  /**
   * EIO on one file: the share is fine, so the file is left alone for a growing pause and the rest goes on. It counts
   * as there but busy: never gone, never replaced, never converted. Throws when it is the share after all.
   */
  const spare = async (relative, error) => {
    try { await confirmShare(relative, error) } catch (worse) {
      // So many that it looks like the share: this round ends, but these files get their pause as well. Otherwise all of them are
      // read again at once in every round, and each round ends before anything else has left.
      if (isFileFault(error)) readiness.unreadable(relative, tracker.entry(relative))
      throw worse
    }
    readiness.unreadable(relative, tracker.entry(relative))
    withheld.set(relative, 'not-ready')
  }

  /** One look at the whole folder, between two looks at the marker: a share that went away during it ends it. */
  const look = async () => {
    tracker.forget()
    guard.reset()
    await guard.check()
    const started = performance.now()
    const result = await list()
    for (const relative of result.unreadable) faulty.add(relative)
    if (faulty.size >= MAX_FAULTY) throw guard.trip(new FolderTrouble('io-error', 'EIO'))
    await guard.check()
    tracker.record(result)
    blocked.clear()
    readiness.looked(tracker.entry)
    counters.lookMs = Math.round(performance.now() - started)
    counters.files = result.files.size
    return result
  }

  const write = async (relative, bytes, mtimeMs, vault, expect) => {
    await guard.check()
    const now = await statOf(relative)
    const known = tracker.entry(relative)
    // A file nobody has looked at yet, or that moved on since: somebody is writing it.
    if (now && (!known || known.size !== now.size || known.mtimeMs !== now.mtimeMs || !tracker.isSettled(known))) throw stale(relative)
    before.set(relative, now)
    let entry
    try {
      entry = await io.transfer(bytes.byteLength * 2, () => inner.write(relative, bytes, mtimeMs, vault, expect))
    } catch (error) {
      if (error instanceof FolderTrouble || String(error?.message).startsWith('SYNC_STALE')) throw error
      if (isShareError(error)) throw shareTrouble(error)
      await guard.check()
      // No error of the file system: the path leads through a link, or the name is not allowed. That says nothing about the share.
      if (typeof error?.code === 'string') refused += 1
      if (refused >= MAX_REFUSED_WRITES) throw new FolderTrouble('not-writable', error.code ?? '')
      // Open in another program: the version from the other device waits, as for an open note in the app.
      if (['EACCES', 'EPERM', 'EBUSY', 'ETXTBSY'].includes(error.code)) throw stale(relative)
      throw error
    } finally {
      before.delete(relative)
    }
    refused = 0
    // Written, but where? Only a folder that still passes counts; else the engine does not record the file.
    await guard.check()
    tracker.wrote(entry)
    counters.written += 1
    return entry
  }

  const host = {
    vaultId: () => inner.vaultId(),
    async scan() {
      const last = tracker.listing()
      if (!last || performance.now() - last.at > LISTING_MS) await look()
      return [...tracker.listing().files.values()].filter((entry) => tracker.isSettled(entry) && !withheld.has(entry.path))
    },
    async stat(relative) {
      const info = await statOf(relative)
      return info?.file ? { size: info.size, mtimeMs: info.mtimeMs } : null
    },
    /** Only a settled file, and only when it did not change while it was read. */
    async read(relative, vault) {
      const known = tracker.entry(relative)
      const first = await statOf(relative)
      if (!first) await guard.check()
      if (!first) throw Object.assign(new Error('The file is gone.'), { code: 'ENOENT' })
      if (!known || !tracker.isSettled(known) || known.size !== first.size || known.mtimeMs !== first.mtimeMs) throw Object.assign(new Error('The file is still being written.'), { code: 'EBUSY' })
      let bytes
      try { bytes = await io.transfer(first.size, () => inner.read(relative, vault)) } catch (error) {
        if (OPEN_ELSEWHERE.has(error?.code)) { readiness.open(relative, known); withheld.set(relative, 'not-ready') }
        if (isShareError(error)) throw shareTrouble(error)
        await guard.check()
        throw error
      }
      const last = await statOf(relative)
      if (!last || last.size !== first.size || last.mtimeMs !== first.mtimeMs || bytes.byteLength !== first.size) {
        await guard.check()
        throw Object.assign(new Error('The file changed while it was read.'), { code: 'EBUSY' })
      }
      // What the sync wrote or recorded is whole. Anything else has to look whole before it leaves.
      const base = state.tracked()[relative]
      const isKnown = tracker.isOwn(known) || (base && base.size === known.size && base.mtimeMs === known.mtimeMs)
      if (!isKnown && !readiness.check(relative, { size: known.size, mtimeMs: known.mtimeMs, ctimeMs: known.ctimeMs }, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))) {
        withheld.set(relative, 'not-ready')
        throw Object.assign(new Error('The file is not complete yet.'), { code: 'EBUSY' })
      }
      return bytes
    },
    write,
    async remove(relative, vault, expect) {
      await guard.check()
      const size = tracker.entry(relative)?.size ?? 0
      removing.add(relative)
      try {
        await io.transfer(size * 2, () => inner.remove(relative, vault, expect))
      } catch (error) {
        if (isShareError(error)) throw shareTrouble(error)
        throw error
      } finally { removing.delete(relative) }
      await guard.check()
      tracker.removed(relative)
      counters.removed += 1
    },
    async readState(vaultId) {
      const json = await inner.readState(vaultId)
      if (vaultId === await inner.vaultId()) state.remember(json)
      return json
    },
    async writeState(vaultId, json) {
      await inner.writeState(vaultId, json)
      // The merge versions of single notes go through the same call under other names.
      if (vaultId === await inner.vaultId()) state.remember(json)
    },
    readSecrets: (slot) => inner.readSecrets(slot),
    writeSecrets: (json, slot) => inner.writeSecrets(json, slot),
  }

  for (const name of ['scan', 'stat', 'read', 'write', 'remove']) {
    const original = host[name]
    host[name] = async (...args) => {
      if (guard.trouble()) throw guard.trouble()
      const [relative] = args
      // `expect`: the bytes the engine wants to replace. Without them the file is new here.
      const refusal = () => (name === 'remove' || (name === 'write' && args[4]?.sha256) ? stale(relative) : unreadable())
      if (!['scan', 'stat'].includes(name) && readiness.isUnreadable(relative)) throw refusal()
      try { return await original(...args) } catch (error) {
        if (name === 'scan' || !isFileFault(error)) throw guard.trip(error)
        try { await spare(relative, error) } catch (worse) { throw guard.trip(worse) }
        // The engine takes a `stat` that fails for "not there". It is there, and equal to nothing.
        if (name === 'stat') return { size: -1, mtimeMs: 0 }
        throw refusal()
      }
    }
  }
  for (const name of ['readState', 'writeState', 'readSecrets', 'writeSecrets']) {
    const original = host[name]
    host[name] = async (...args) => {
      try { return await original(...args) } catch (error) { throw guard.trip(stateTrouble(error)) }
    }
  }

  return {
    host,
    look,
    withheld,
    blocked,
    spare,
    confirmShare,
    newRound: () => faulty.clear(),
    statOf,
    isBusy: (relative) => withheld.has(relative) || tracker.underLink(relative) || tracker.listing()?.unclear.has(relative) || (tracker.entry(relative) !== null && !tracker.isSettled(tracker.entry(relative))),
    /** Fails unless the file is really not there: the last look before a delete leaves for the other devices. */
    async assertGone(relative) {
      await guard.check()
      const spared = async (error) => { try { await spare(relative, error) } catch (worse) { throw guard.trip(worse) } return false }
      try { if (await statOf(relative)) return false } catch (error) { return spared(error) }
      // A path through a folder that cannot be opened would look the same.
      try { await resolveInside(config.folder, relative, { allowMissing: true }) } catch (error) {
        if (isShareError(error)) return spared(shareTrouble(error))
        // A link or a file where a folder was: the note may still exist. Not gone, and no reason to stop the rest.
        blocked.add(relative)
        return false
      }
      return true
    },
    async removeStaleTemporary() {
      for (const target of tracker.staleTemporary()) {
        await guard.check()
        await io.run(() => fsp.rm(target, { force: true })).catch((error) => { if (error instanceof FolderTrouble) throw error })
      }
    },
  }
}

/** The engine's own state of this folder, as it was last read or written: which files are synced, with their ids and sizes. */
export const createStateView = () => {
  let json = null
  let bytes = 0
  let files = {}
  let ids = null
  const tracked = () => {
    if (json !== null) {
      try { files = Object.assign(Object.create(null), JSON.parse(json).files) } catch { files = Object.create(null) }
      json = null
      ids = null
    }
    return files
  }
  return {
    remember(text) {
      json = text
      bytes = text?.length ?? 0
      if (text === null) { files = Object.create(null); ids = null }
    },
    tracked,
    /** About the size of the state on disk. */
    bytes: () => bytes,
    pathOf(id) {
      const now = tracked()
      ids ??= new Map(Object.entries(now).map(([relative, base]) => [base.id, relative]))
      return ids.get(id) ?? null
    },
  }
}
