import fsp from 'node:fs/promises'
import { FolderTrouble, isShareError } from './errors.mjs'

const CALL_MS = 30_000

/**
 * File calls on the synced folder. Each one has a deadline: a share whose server is gone can hold a call for minutes.
 * A call that ran out of time still occupies a file thread, so while one hangs no other is started: the folder counts
 * as not answering. An error about the share (not about one file) is a FolderTrouble, which ends the cycle.
 */
export const createFolderIo = ({ callMs = CALL_MS } = {}) => {
  let hanging = 0
  const run = async (operation, ms = callMs) => {
    if (hanging > 0) throw new FolderTrouble('not-answering')
    let timer
    const work = operation()
    const deadline = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        hanging += 1
        const back = () => { hanging -= 1 }
        work.then(back, back)
        reject(new FolderTrouble('not-answering'))
      }, ms)
    })
    try {
      return await Promise.race([work, deadline])
    } catch (error) {
      if (isShareError(error)) throw new FolderTrouble('io-error', error.code)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    run,
    /** A transfer of `bytes` gets a second for each half megabyte on top. */
    transfer: (bytes, operation) => run(operation, callMs + Math.ceil((bytes || 0) / 512 / 1024) * 1000),
    hanging: () => hanging,
    lstat: (target) => run(() => fsp.lstat(target)),
    readdir: (target) => run(() => fsp.readdir(target, { withFileTypes: true })),
    readText: (target) => run(() => fsp.readFile(target, 'utf8')),
  }
}
