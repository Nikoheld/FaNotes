'use strict'
// Worker thread entry of sync-state-gc.cjs: the compaction never runs on the main process thread. The main process
// calls `spawnCompaction(data)`; the same file is the worker's entry point.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

function spawnCompaction(data) {
  return new Worker(__filename, { workerData: data })
}

if (!isMainThread && parentPort && workerData?.directory) {
  const { compactSyncStates } = require('./sync-state-gc.cjs')
  compactSyncStates({ ...workerData, configuredVaultIds: workerData.configuredVaultIds ? new Set(workerData.configuredVaultIds) : null })
    .then((report) => parentPort.postMessage({ ok: true, report }), (error) => parentPort.postMessage({ ok: false, message: String(error?.message || error) }))
}

module.exports = { spawnCompaction }
