'use strict'

const fsp = require('node:fs/promises')

const { renameWithRetry, retryWhileBusy } = require('./fs-retry.cjs')

/**
 * Moves a file or folder. A rename keeps the entry; across devices (EXDEV) it is copied and the source removed.
 * The copy keeps modification times (the tree sorts by them and sync compares them) and never replaces an existing
 * destination: `errorOnExist` alone is ignored while `force` is on, which it is by default.
 * Once the copy is complete the move has succeeded: removing the source is retried while Windows reports it busy, and
 * a source that still cannot be removed is left behind with a warning. Failing there would report an error for a
 * move that did happen and a retry would copy everything again (a folder may also be partly deleted by then).
 */
async function relocatePath(source, destination, { rename = renameWithRetry, remove = fsp.rm, retry = {} } = {}) {
  try {
    await rename(source, destination)
    return
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
  }
  await fsp.cp(source, destination, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true })
  try {
    await retryWhileBusy(() => remove(source, { recursive: true, force: true }), retry)
  } catch (error) {
    console.warn('Quelle nach dem Verschieben konnte nicht entfernt werden:', error?.message ?? error)
  }
}

module.exports = { relocatePath }
