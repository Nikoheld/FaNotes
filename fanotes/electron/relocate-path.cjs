'use strict'

const fsp = require('node:fs/promises')

const { renameWithRetry } = require('./fs-retry.cjs')

/**
 * Moves a file or folder. A rename keeps the entry; across devices (EXDEV) it is copied and the source removed.
 * The copy keeps modification times (the tree sorts by them and sync compares them) and never replaces an existing
 * destination: `errorOnExist` alone is ignored while `force` is on, which it is by default.
 */
async function relocatePath(source, destination, { rename = renameWithRetry } = {}) {
  try {
    await rename(source, destination)
    return
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
  }
  await fsp.cp(source, destination, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
  await fsp.rm(source, { recursive: true, force: true })
}

module.exports = { relocatePath }
