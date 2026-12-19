'use strict'

// Writing an archive deflates every entry in JavaScript, synchronously: a note with a few MB of ink holds the main
// process for hundreds of milliseconds at each pack and each history snapshot (typed into, that is every few
// seconds). Big jobs run in one worker thread instead; small ones (a text note is a few KB) stay inline, where the
// round trip would cost more than the work. A worker that cannot start or dies falls back to the inline call.

const path = require('node:path')
const { Worker } = require('node:worker_threads')

const INLINE_BELOW_BYTES = 256 * 1024

let worker = null
let sequence = 0
const pending = new Map()

/** The worker keeps the process alive only while it writes: the app and scripts end without closing it first. */
const holdWhileWriting = () => { if (pending.size) worker?.ref(); else worker?.unref() }

function failAll(error) {
  const waiters = [...pending.values()]
  pending.clear()
  if (worker) {
    const current = worker
    worker = null
    current.terminate().catch(() => undefined)
  }
  for (const waiter of waiters) waiter.reject(error)
}

function ensure() {
  if (worker) return worker
  const next = new Worker(path.join(__dirname, 'fanote-zip-worker.cjs'))
  next.on('message', (message) => {
    const waiter = pending.get(message?.id)
    if (!waiter) return
    pending.delete(message.id)
    holdWhileWriting()
    if (message.ok) waiter.resolve(message.result)
    else waiter.reject(Object.assign(new Error(message.message || 'archive write failed'), { code: message.code, fromWorker: true }))
  })
  next.on('error', failAll)
  next.on('exit', (code) => {
    if (worker !== next) return
    worker = null
    if (pending.size) failAll(new Error(`The archive worker ended (${code}).`))
  })
  worker = next
  return next
}

function ask(payload) {
  const id = ++sequence
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    try {
      ensure().postMessage({ ...payload, id })
      holdWhileWriting()
    } catch (error) {
      pending.delete(id)
      holdWhileWriting()
      reject(error)
    }
  })
}

const sizeOf = (entries) => {
  let total = 0
  const list = entries instanceof Map ? entries.values() : entries
  for (const item of list) total += (item?.data ?? item)?.length ?? 0
  return total
}

/** `core.writeZip(entries)` where `entries` is `[{ name, data, method }]`. */
async function writeZip(core, entries) {
  if (sizeOf(entries) < INLINE_BELOW_BYTES) return core.writeZip(entries)
  try {
    return await ask({ kind: 'writeZip', entries })
  } catch (error) {
    if (error?.fromWorker) throw error
    return core.writeZip(entries)
  }
}

/** `core.writeFanote(args)` (`args.entries` is a Map name -> bytes). */
async function writeFanote(core, args) {
  if (sizeOf(args.entries) < INLINE_BELOW_BYTES) return core.writeFanote(args)
  try {
    return await ask({ kind: 'writeFanote', args })
  } catch (error) {
    if (error?.fromWorker) throw error
    return core.writeFanote(args)
  }
}

function close() {
  const current = worker
  worker = null
  // Work still in flight would never be answered once the worker is gone (its exit event is ignored for a worker
  // that was already detached), so every waiter gets a rejection instead of hanging at quit.
  const waiters = [...pending.values()]
  pending.clear()
  for (const waiter of waiters) waiter.reject(Object.assign(new Error('The archive worker was closed.'), { fromWorker: true }))
  return current ? current.terminate() : Promise.resolve(0)
}

module.exports = { writeZip, writeFanote, close, INLINE_BELOW_BYTES }
