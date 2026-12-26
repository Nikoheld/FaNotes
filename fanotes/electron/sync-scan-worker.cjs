'use strict'

const { parentPort } = require('node:worker_threads')
const { scanDirectory } = require('./sync-scan.cjs')

parentPort.on('message', async ({ id, root, linkedFolders }) => {
  try {
    const entries = []
    await scanDirectory(root, [root], '', 0, entries, linkedFolders)
    parentPort.postMessage({ id, entries })
  } catch (error) {
    // Handed on as it is: a vault that was read only in part must never look like one with fewer notes.
    parentPort.postMessage({ id, error: { message: error?.message ?? String(error), code: error?.code } })
  }
})
