import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

// One way to replace a small store file (profile, share record, homework list, report): the bytes are written to a
// temporary name beside the target, fsynced, renamed over the target, and the directory entry is fsynced too. A
// crash or power loss then leaves the old file or the new one, never an empty or half-written one. A failed write
// removes its temporary name (a full disk used to leave one per attempt).
//
// `data` is a string or Buffer. Returns nothing; throws what the filesystem threw.

const syncDirectory = async (directory) => {
  let handle
  try {
    handle = await fs.open(directory, 'r')
    await handle.sync()
  } catch {
    // Some filesystems (and Windows) cannot fsync a directory: the rename itself already happened.
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export const writeFileAtomic = async (target, data, { mode = 0o600 } = {}) => {
  const temporary = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', mode)
  try {
    await handle.writeFile(data, typeof data === 'string' ? 'utf8' : undefined)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    await fs.rename(temporary, target)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await syncDirectory(dirname(target))
}
