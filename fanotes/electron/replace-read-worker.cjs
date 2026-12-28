'use strict'

// The system calls of replace-read.cjs, one right after the other. As a worker thread of the app, or called directly.

const fs = require('node:fs')
const { isMainThread, parentPort } = require('node:worker_threads')

const lookAt = (file) => { try { return fs.lstatSync(file) } catch (error) { if (error?.code === 'ENOENT') return null; throw error } }
const same = (info, since) => Boolean(info) && info.isFile() && info.ino === since.ino && info.size === since.size && info.mtimeMs === since.mtimeMs

/** `since`: the file as last looked at (null: replace whatever is there). Returns whether it was replaced; if not, nothing was written. */
const replaceStep = ({ temporary, target, since }) => {
  if (since && !same(lookAt(target), since)) return false
  // Nothing may come between these two calls: what another program writes here is lost.
  fs.renameSync(temporary, target)
  return true
}

if (!isMainThread && parentPort && require.main === module) {
  parentPort.on('message', (step) => {
    try { parentPort.postMessage({ result: replaceStep(step) }) } catch (error) { parentPort.postMessage({ error: { message: String(error?.message ?? error), code: error?.code } }) }
  })
}

module.exports = { replaceStep }
