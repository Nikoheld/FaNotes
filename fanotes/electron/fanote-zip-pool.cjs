'use strict'

// Writing an archive deflates every entry in JavaScript, synchronously: a note with a few MB of ink holds the main
// process for hundreds of milliseconds at each pack and each history snapshot (typed into, that is every few
// seconds). Big jobs run in one worker thread instead; small ones (a text note is a few KB) stay inline, where the
// round trip would cost more than the work. The same worker compares handwriting (two versions of a note.famd are parsed for
// that). A worker that cannot start or dies falls back to the inline call.

const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { sameFamdNote: sameFamdInline } = require('./famd.cjs')

const INLINE_BELOW_BYTES = 256 * 1024

let worker = null
let sequence = 0
let closings = 0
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

const closedError = () => Object.assign(new Error('The archive worker was closed.'), { fromWorker: true })

/** Copied for the worker in pieces of this size, with a turn for everybody else in between. */
const PIECE_BYTES = 2 * 1024 * 1024

/** An entry that stays in its file (`core.isStoredSource`) has a length but no bytes. */
const needsSharing = (data) => ArrayBuffer.isView(data) && data.length > PIECE_BYTES

/**
 * Bytes the worker can read without the main thread copying them in one go (what postMessage does with them: 20 to 100 ms
 * for a page of 15 MB, and more for a PDF). The worker only reads them; the caller keeps its own.
 */
async function shareable(data) {
  if (!needsSharing(data)) return data
  const shared = new Uint8Array(new SharedArrayBuffer(data.length))
  for (let at = 0; at < data.length; at += PIECE_BYTES) {
    if (at) await new Promise((resolve) => { setImmediate(resolve) })
    shared.set(data.subarray(at, at + PIECE_BYTES), at)
  }
  return shared
}

/** Asks the worker with `payloadOf(...parts)`, where big parts are handed over in pieces first. Closing the pool meanwhile ends it. */
async function askWith(parts, payloadOf) {
  if (!parts.some(needsSharing)) return ask(payloadOf(parts))
  const at = closings
  const shared = []
  for (const data of parts) shared.push(await shareable(data))
  if (at !== closings) throw closedError()
  return ask(payloadOf(shared))
}

const sizeOf = (entries) => {
  let total = 0
  const list = entries instanceof Map ? entries.values() : entries
  for (const item of list) {
    const data = item?.data ?? item
    if (ArrayBuffer.isView(data)) total += data.length
  }
  return total
}

/** `core.writeZip(entries)` where `entries` is `[{ name, data, method }]`. */
async function writeZip(core, entries) {
  if (sizeOf(entries) < INLINE_BELOW_BYTES) return core.writeZip(entries)
  try {
    return await askWith(entries.map((entry) => entry.data), (parts) => ({ kind: 'writeZip', entries: entries.map((entry, index) => ({ ...entry, data: parts[index] })) }))
  } catch (error) {
    if (error?.fromWorker) throw error
    return core.writeZip(entries)
  }
}

/** `core.writeFanote(args)` (`args.entries` is a Map name -> bytes). */
const writeFanote = (core, args) => archiveJob(core, 'writeFanote', args)
/** `core.writeFanoteParts(args)`: the same archive in pieces, with entries that stay in their file. */
const writeFanoteParts = (core, args) => archiveJob(core, 'writeFanoteParts', args)

async function archiveJob(core, kind, args) {
  if (sizeOf(args.entries) < INLINE_BELOW_BYTES) return core[kind](args)
  try {
    const names = [...args.entries.keys()]
    return await askWith([...args.entries.values()], (parts) => ({ kind, args: { ...args, entries: new Map(names.map((name, index) => [name, parts[index]])) } }))
  } catch (error) {
    if (error?.fromWorker) throw error
    return core[kind](args)
  }
}

/** True when two texts of note.famd are the same note: equal but for page statistics and timestamps. Throws when that cannot be said. */
async function sameFamdNote(a, b) {
  if (a.length + b.length < INLINE_BELOW_BYTES) return sameFamdInline(a, b)
  try {
    return await askWith([a, b], (parts) => ({ kind: 'sameFamdNote', a: parts[0], b: parts[1] }))
  } catch (error) {
    if (error?.fromWorker) throw error
    return sameFamdInline(a, b)
  }
}

/** A PNG of a window picture (bitmap-png.cjs). Rejects when the worker cannot make it: the caller has another way. */
const pngOf = (pixels, width, height) => askWith([pixels], (parts) => ({ kind: 'png', pixels: parts[0], width, height }))

function close() {
  closings += 1
  const current = worker
  worker = null
  // Work still in flight would never be answered once the worker is gone (its exit event is ignored for a worker
  // that was already detached), so every waiter gets a rejection instead of hanging at quit.
  const waiters = [...pending.values()]
  pending.clear()
  for (const waiter of waiters) waiter.reject(closedError())
  return current ? current.terminate() : Promise.resolve(0)
}

module.exports = { writeZip, writeFanote, writeFanoteParts, sameFamdNote, pngOf, close, INLINE_BELOW_BYTES }
