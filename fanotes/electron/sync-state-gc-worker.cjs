'use strict'
// Worker thread entry of sync-state-gc.cjs: the compaction never runs on the main process thread.
const { parentPort, workerData } = require('node:worker_threads')
const { compactSyncStates } = require('./sync-state-gc.cjs')

compactSyncStates({ ...workerData, configuredVaultIds: workerData.configuredVaultIds ? new Set(workerData.configuredVaultIds) : null })
  .then((report) => parentPort.postMessage({ ok: true, report }), (error) => parentPort.postMessage({ ok: false, message: String(error?.message || error) }))
