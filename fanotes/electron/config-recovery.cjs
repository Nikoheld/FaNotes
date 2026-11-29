'use strict'

const fsp = require('node:fs/promises')

/**
 * Saves a config file that could not be read (damaged JSON, oversized, wrong shape) as `<file>.corrupt-<timestamp>`
 * before defaults are written over it. Returns the backup path, or null when no copy could be made.
 */
async function preserveUnreadableConfig(file, now = Date.now()) {
  const backup = `${file}.corrupt-${new Date(now).toISOString().replace(/[:.]/gu, '-')}`
  try {
    await fsp.copyFile(file, backup, require('node:fs').constants.COPYFILE_EXCL)
    await fsp.chmod(backup, 0o600).catch(() => {})
    return backup
  } catch {
    return null
  }
}

module.exports = { preserveUnreadableConfig }
