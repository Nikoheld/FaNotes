'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS', 'EACCES'])

/**
 * Make a finished temporary file appear at `targetPath` only when that path
 * is absent. `link` fails with EEXIST for a file, directory, or symlink, so a
 * PDF or book import cannot replace a note that already uses the name.
 * Filesystems without hard links check the name and rename the finished file into place, so the final name never
 * holds a partial file; only when even that is impossible (EXDEV) does it fall back to an exclusive create.
 */
async function publishNewFile(temporaryPath, targetPath, linkImpl = fsp.link) {
  try {
    await linkImpl(temporaryPath, targetPath)
  } catch (error) {
    if (error?.code === 'EEXIST' || !LINK_UNSUPPORTED.has(error?.code)) throw error
    if (await fsp.lstat(targetPath).then(() => true, () => false)) throw Object.assign(new Error(`EEXIST: ${targetPath}`), { code: 'EEXIST' })
    try {
      await fsp.rename(temporaryPath, targetPath)
      return
    } catch (renameError) {
      if (renameError?.code !== 'EXDEV') throw renameError
    }
    const handle = await fsp.open(
      targetPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
      0o600,
    )
    try {
      await handle.writeFile(await fsp.readFile(temporaryPath))
      await handle.sync()
    } catch (writeError) {
      await handle.close().catch(() => {})
      await fsp.rm(targetPath, { force: true }).catch(() => {})
      throw writeError
    }
    await handle.close()
  }
  await fsp.unlink(temporaryPath).catch(() => {})
}

module.exports = { publishNewFile }
