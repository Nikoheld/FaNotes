'use strict'

// Small state files (window geometry, theme hint, personal model + report) that are replaced as a whole: a
// crash or power loss must leave either the old or the new content, never a truncated file.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')

const temporaryName = (target) => `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0)

function writeFileAtomicSync(target, data, mode = 0o600) {
  const temporary = temporaryName(target)
  const fd = fs.openSync(temporary, flags, mode)
  try {
    try {
      fs.writeFileSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(temporary, target)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

async function writeFileAtomic(target, data, mode = 0o600) {
  const temporary = temporaryName(target)
  const handle = await fsp.open(temporary, flags, mode)
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fsp.rename(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

module.exports = { writeFileAtomic, writeFileAtomicSync }
