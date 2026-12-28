'use strict'

/**
 * Puts a finished temporary file in the place of the version it was made from. Another program (a cloud folder's client,
 * FaNotes on another computer with the same network folder) does not know our locks. It can write the file between the app's
 * last look at it and the rename over it, and what a rename replaces is gone unseen. So the file is looked at once more in the
 * very step that replaces it: two system calls, one right after the other, in a worker thread. A busy app does not stretch that
 * moment, and a network drive that hangs does not freeze the window.
 *
 * What stays open: a version written between those two calls is replaced unseen. On a local drive that is far shorter than
 * before; on a slow network drive it lasts as long as the drive takes to answer, so nothing is gained there.
 *
 * Do not move the old file aside to close that gap. The name would be missing for a moment at every save, and whoever lists the
 * folder then (a cloud folder's client, another computer) takes the note for deleted.
 */

const path = require('node:path')
const { publishNewFile } = require('./exclusive-publish.cjs')
const { retryWhileBusy } = require('./fs-retry.cjs')
const { replaceStep } = require('./replace-read-worker.cjs')

const LOOKS = 4
const MOST_WORKERS = 4
/** A worker without work ends after this time; the next save starts another one. */
const IDLE_MS = 60_000

// ── The worker threads ──

/** Only in the app itself: a command line program or the AI access waits for its own drive. */
const usesWorkers = () => Boolean(process.versions.electron) && process.type === 'browser'
const idle = []
const waiting = []
let running = 0

const startWorker = () => {
  const { Worker } = require('node:worker_threads')
  const entry = { worker: new Worker(path.join(__dirname, 'replace-read-worker.cjs')), job: null, timer: null }
  running += 1
  const ended = (error) => {
    if (entry.ended) return
    entry.ended = true
    running -= 1
    clearTimeout(entry.timer)
    if (idle.includes(entry)) idle.splice(idle.indexOf(entry), 1)
    entry.job?.reject(error)
    entry.job = null
    next()
  }
  entry.worker.on('message', ({ result, error }) => {
    const { job } = entry
    entry.job = null
    entry.worker.unref()
    idle.push(entry)
    entry.timer = setTimeout(() => { void entry.worker.terminate() }, IDLE_MS)
    entry.timer.unref()
    if (error) job.reject(Object.assign(new Error(error.message), error))
    else job.resolve(result)
    next()
  })
  entry.worker.on('error', ended)
  entry.worker.on('exit', () => ended(new Error('The thread that replaces files ended.')))
  return entry
}

function next() {
  while (waiting.length) {
    const entry = idle.pop() ?? (running < MOST_WORKERS ? startWorker() : null)
    if (!entry) return
    clearTimeout(entry.timer)
    entry.job = waiting.shift()
    // The app does not end while a file is being replaced.
    entry.worker.ref()
    entry.worker.postMessage(entry.job.step)
  }
}

const runStep = (step) => {
  if (!usesWorkers()) return Promise.resolve().then(() => replaceStep(step))
  return new Promise((resolve, reject) => { waiting.push({ step, resolve, reject }); next() })
}

// ── Replacing ──

/**
 * `look()`: the file as it is now (fs.Stats), null when there is none and none is expected, or it throws because the file is not
 * the version `temporary` was made from. It is asked again when the file changed after its answer.
 */
async function replaceRead(temporary, target, look) {
  for (let attempt = 1; ; attempt += 1) {
    const now = await look()
    if (!now) {
      try { return await publishNewFile(temporary, target) } catch (error) {
        if (error?.code === 'EEXIST' && attempt < LOOKS) continue
        throw error
      }
    }
    const { ino, size, mtimeMs } = now
    // The last time without a comparison: a drive that reports another time or number at every look, and the bytes were the same.
    if (await retryWhileBusy(() => runStep({ temporary, target, since: attempt < LOOKS ? { ino, size, mtimeMs } : null }))) return
  }
}

module.exports = { replaceRead }
