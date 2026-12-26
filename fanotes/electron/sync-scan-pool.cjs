'use strict'

// One worker thread lists the vault for the sync (sync-scan.cjs). It is started with the first scan, kept for the next
// ones and never keeps the process alive by itself. A worker that cannot start or dies: the list is made here instead.

const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { scanDirectory } = require('./sync-scan.cjs')

let worker = null
let sequence = 0
const pending = new Map()

/** Every scan that waits for `failed` is answered with "no worker", so the caller scans itself. */
const drop = (failed) => {
  if (worker !== failed) return
  worker = null
  const waiters = [...pending.values()]
  pending.clear()
  for (const waiter of waiters) waiter.lost()
  void failed.terminate().catch(() => undefined)
}

const ensure = () => {
  if (worker) return worker
  const next = new Worker(path.join(__dirname, 'sync-scan-worker.cjs'))
  next.on('message', ({ id, entries, error }) => {
    const waiter = pending.get(id)
    if (!waiter) return
    pending.delete(id)
    if (!pending.size) next.unref()
    if (error) waiter.reject(Object.assign(new Error(error.message), error.code ? { code: error.code } : {}))
    else waiter.resolve(entries)
  })
  next.on('error', () => drop(next))
  next.on('exit', () => drop(next))
  worker = next
  return next
}

const scanHere = async (root, linkedFolders) => {
  const entries = []
  await scanDirectory(root, [root], '', 0, entries, linkedFolders)
  return entries
}

/** Every file of the vault at `root` that may sync: `{ path, size, mtimeMs, ctimeMs }`. Rejects when a folder could not be read. */
const scanVault = (root, linkedFolders) => new Promise((resolve, reject) => {
  const id = ++sequence
  const here = () => scanHere(root, linkedFolders).then(resolve, reject)
  try {
    const current = ensure()
    pending.set(id, { resolve, reject, lost: here })
    current.ref()
    current.postMessage({ id, root, linkedFolders })
  } catch {
    pending.delete(id)
    void here()
  }
})

const close = () => { if (worker) drop(worker) }

module.exports = { scanVault, close }
