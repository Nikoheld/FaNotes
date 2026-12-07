'use strict'
// Worker thread of fanote-zip-pool.cjs: the archive writer (a pure-JS deflate) for big notes and history snapshots.
const { parentPort } = require('node:worker_threads')
const core = require('./fanote-core.bundle.cjs')

parentPort.on('message', async (message) => {
  try {
    if (message.kind === 'writeZip') {
      parentPort.postMessage({ id: message.id, ok: true, result: core.writeZip(message.entries) })
    } else if (message.kind === 'writeFanote') {
      parentPort.postMessage({ id: message.id, ok: true, result: await core.writeFanote(message.args) })
    } else {
      throw new Error(`unknown job ${message.kind}`)
    }
  } catch (error) {
    parentPort.postMessage({ id: message.id, ok: false, message: String(error?.message || error), code: error?.code })
  }
})
