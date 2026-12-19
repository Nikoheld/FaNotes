'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS', 'EACCES'])

/**
 * Make a finished temporary file appear at `targetPath` only when that path
 * is absent. `link` fails with EEXIST for a file, directory, or symlink, so a
 * PDF or book import cannot replace a note that already uses the name.
 * Filesystems without hard links reserve the name with an exclusive create and rename the finished file over that
 * placeholder, so the final name never holds a partial file and an existing file is never replaced.
 */
async function publishNewFile(temporaryPath, targetPath, linkImpl = fsp.link) {
  try {
    await linkImpl(temporaryPath, targetPath)
  } catch (error) {
    if (error?.code === 'EEXIST' || !LINK_UNSUPPORTED.has(error?.code)) throw error
    // Reserve the name first: an exclusive create fails with EEXIST when anything already uses it, so nothing is
    // ever replaced. The finished file is then renamed over this empty placeholder, so the name never holds half a
    // file; only when rename is impossible (EXDEV) are the bytes written into the reserved file itself.
    const handle = await fsp.open(
      targetPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0),
      0o600,
    )
    let renamed = false
    try {
      // A network share may ignore the exclusive flag and open the file that is there. Ours is empty.
      if ((await handle.stat()).size > 0) {
        await handle.close()
        throw Object.assign(new Error(`EEXIST: file already exists, '${targetPath}'`), { code: 'EEXIST', notOurs: true })
      }
      await handle.close()
      try {
        await fsp.rename(temporaryPath, targetPath)
        renamed = true
      } catch (renameError) {
        if (renameError?.code !== 'EXDEV') throw renameError
        await fsp.writeFile(targetPath, await fsp.readFile(temporaryPath), { flag: 'r+' })
        const written = await fsp.open(targetPath, 'r+')
        try { await written.sync() } finally { await written.close() }
      }
    } catch (writeError) {
      await handle.close().catch(() => {})
      if (!renamed && !writeError?.notOurs) await fsp.rm(targetPath, { force: true }).catch(() => {})
      throw writeError
    }
    if (renamed) return
  }
  await fsp.unlink(temporaryPath).catch(() => {})
}

module.exports = { publishNewFile }
