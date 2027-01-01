'use strict'

const path = require('node:path')
const { Worker } = require('node:worker_threads')

/**
 * One long-lived worker for heavy `.famd` reads and ink-preserving rewrites.
 * Messages stay small: samples travel as a transferred Float64Array, or the
 * worker returns the finished file text and the main thread only writes it.
 */
let worker = null
let sequence = 0
const pending = new Map()

function failAll(error) {
  for (const waiter of pending.values()) waiter.reject(error)
  pending.clear()
  if (worker) {
    const current = worker
    worker = null
    current.terminate().catch(() => undefined)
  }
}

function ensure() {
  if (worker) return worker
  const next = new Worker(path.join(__dirname, 'famdOpenWorker.mjs'))
  next.on('message', (message) => {
    const waiter = pending.get(message?.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.ok) waiter.resolve(message.result)
    else waiter.reject(new Error(message.message || 'Die Handschrift konnte nicht gelesen werden.'))
  })
  next.on('error', (error) => failAll(error))
  next.on('exit', (code) => {
    if (worker !== next) return
    worker = null
    if (pending.size) failAll(new Error(`Der Handschrift-Worker wurde beendet (${code}).`))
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
    } catch (error) {
      pending.delete(id)
      reject(error)
    }
  })
}

function close() {
  if (!worker) return Promise.resolve(0)
  const current = worker
  worker = null
  failAll(new Error('Der Handschrift-Worker wurde beendet.'))
  return current.terminate()
}

function openFile(filePath, maxChars) {
  return ask({ op: 'open', filePath, maxChars })
}

/** What "whose is it" needs of a large file (famdOwner.mjs `readFamdFacts`). */
function ownerFacts(filePath) {
  return ask({ op: 'ownerFacts', filePath })
}

/** A new text or new statistics beside the stored ink. `expect` as for `composeMarkdown`. */
function composeFile(filePath, markdown, paperStyle, maxChars, expect = null) {
  return ask({ op: 'compose', filePath, markdown, paperStyle, maxChars, ...(expect ? { expect } : {}) })
}

/** New ink; `markdown`, `known` and `apart` as for `composeInkSave` (ink-arrival.cjs), whose result comes back. */
function composeInk(filePath, markdown, paperStyle, maxChars, inkJson, known, apart = false) {
  return ask({ op: 'composeInk', filePath, markdown, paperStyle, maxChars, inkJson, ...(known === undefined ? {} : { known, apart }) })
}

/** `expect`: the versions a guarded save may replace (note-save-guard.cjs); the worker refuses others with NOTE_STALE. `untouched` as for `composeMarkdownSave`. */
function composeMarkdown(existing, content, expect = null, filePath = null, untouched = false) {
  return ask({ op: 'composeMarkdown', existing, content, untouched, ...(expect ? { expect, filePath } : {}) })
}

function rewriteText(filePath, markdown, maxChars, expect = null) {
  return ask({ op: 'rewriteText', filePath, markdown, maxChars, ...(expect ? { expect } : {}) })
}

/** Whether a sync write takes something of the handwriting inside a large `.md` away (keep-before-sync.cjs). */
function dropsBlock(here, after) {
  return ask({ op: 'dropsBlock', here, after })
}

/** The drawing's top-level fields, parsed in the worker; `strokes` is [] or null. */
function inspectDrawing(drawingJson) {
  return ask({ op: 'inspectDrawing', drawingJson })
}

module.exports = {
  close,
  composeFile,
  composeInk,
  dropsBlock,
  inspectDrawing,
  openFile,
  ownerFacts,
  rewriteText,
  composeMarkdown,
}
