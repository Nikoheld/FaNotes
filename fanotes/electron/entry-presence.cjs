// Is a folder still the one that was seen before, or only an empty one where a drive used to be? Used to decide whether
// an entry that cannot be found is certainly gone (main.cjs, entryCertainlyMissing). When in doubt the answer is no.

const { hiddenEntry } = require('./windowsNames.mjs')
const fs = require('node:fs/promises')
const path = require('node:path')

/** Hidden files do not count: FaNotes itself writes `.fanotes` and others leave `.Trash` or `.DS_Store` in an empty mount point. */
function showsEntries(names) {
  return names.some((name) => !hiddenEntry(name))
}

/**
 * Device, inode and creation time of a folder that shows something; null for an empty or unreadable one, or no folder
 * at all. Two file systems can hand out the same device and inode (two tmpfs), so the creation time counts too. A
 * file system without one reports zero or the change time: `born` is then null and nothing is compared.
 */
async function folderIdentity(directory, stat = fs.lstat, readdir = fs.readdir) {
  try {
    const info = await stat(directory, { bigint: true })
    if (!info.isDirectory() || !showsEntries(await readdir(directory))) return null
    return identityOf(info)
  } catch { return null }
}
const identityOf = (info) => {
  const created = info.birthtimeNs ?? 0n
  return { node: `${info.dev}:${info.ino}`, born: created > 0n && created !== info.ctimeNs ? String(created) : null, created: String(created) }
}

/** Whether `now` is the folder `recorded` was taken from. A recorded identity without a creation time compares none. */
function sameFolder(recorded, now) {
  if (!recorded || !now || recorded.node !== now.node) return false
  return recorded.born === null || recorded.born === now.created
}

/** Whether the folder at this path is still the `recorded` one, also when it is empty by now: a mount point without its drive is not. */
async function isStillFolder(recorded, directory) {
  const info = await fs.lstat(directory, { bigint: true }).catch(() => null)
  return Boolean(info?.isDirectory()) && sameFolder(recorded, identityOf(info))
}

/**
 * A network drive may hand out other numbers after a reconnect, or none (0). Such a folder is the recorded one when it was
 * made at the same moment, and cannot be told from it without a number.
 */
async function isSameAfterReconnect(recorded, directory, lstat = fs.lstat) {
  const info = await lstat(directory, { bigint: true }).catch(() => null)
  if (!info?.isDirectory()) return false
  if (recorded.node.endsWith(':0') || info.ino === 0n) return true
  return recorded.born !== null && recorded.born === identityOf(info).created
}

/** Mount points below `root` from a Linux mount table (/proc/self/mountinfo: field 5, spaces and the like as octal). */
function mountPointsBelow(table, root) {
  return table.split('\n')
    .map((line) => line.split(' ')[4])
    .filter(Boolean)
    .map((point) => point.replace(/\\([0-7]{3})/g, (_all, octal) => String.fromCharCode(Number.parseInt(octal, 8))))
    .filter((point) => point.startsWith(root.endsWith(path.sep) ? root : root + path.sep))
}

/**
 * Remembers the drives seen mounted inside the vault. One that is away leaves an ordinary empty folder behind, which
 * only the mount table tells apart. Linux only: elsewhere there is no table to read and nothing is remembered.
 */
function createMountMemory(readTable = () => (process.platform === 'linux' ? fs.readFile('/proc/self/mountinfo', 'utf8') : Promise.resolve(''))) {
  const seen = new Set()
  return {
    clear() { seen.clear() },
    async remember(root) {
      try { for (const point of mountPointsBelow(await readTable(), root)) seen.add(point) } catch { /* no table: nothing learnt */ }
    },
    /** True when `target` lies under a drive that was mounted inside `root` and is not now (or that cannot be told). */
    async away(root, target) {
      const above = [...seen].filter((point) => target.startsWith(point + path.sep))
      if (!above.length) return false
      try {
        const mounted = new Set(mountPointsBelow(await readTable(), root))
        return above.some((point) => !mounted.has(point))
      } catch { return true }
    },
  }
}

module.exports = { createMountMemory, folderIdentity, isSameAfterReconnect, isStillFolder, mountPointsBelow, sameFolder, showsEntries }
