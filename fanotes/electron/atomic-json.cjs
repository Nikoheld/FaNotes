'use strict'

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

/**
 * Durable JSON write: unique temporary file in the same directory, fsync, rename over the target.
 * A fixed `<file>.tmp` name let two overlapping writers of the same file share one temporary file, so the
 * second rename failed (ENOENT) and its payload could land in the already published file.
 */
async function writeJsonAtomic(file, data, { mode = 0o600 } = {}) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${crypto.randomUUID()}.tmp`
  let handle
  try {
    handle = await fsp.open(temporary, 'wx', mode)
    await handle.writeFile(JSON.stringify(data))
    await handle.sync()
    await handle.close()
    handle = null
    await fsp.rename(temporary, file)
  } catch (error) {
    await handle?.close().catch(() => {})
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

module.exports = { writeJsonAtomic }
