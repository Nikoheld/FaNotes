'use strict'

/**
 * Puts a finished temporary file in the place of the version it was made from, and of no other one. Another program (a cloud
 * folder's client, FaNotes on another computer with the same network folder) does not know our locks. It can write the file
 * between the last look at it and a rename over it, and what a rename replaces is gone unseen. So the file is moved aside first
 * and looked at there:
 *
 *   look at the file   another version: nothing is touched
 *   set it aside       under a hidden name in the same folder; whatever is at the path at that moment is what we hold
 *   look at it there   another version came in between: it goes back to its place, nothing was written
 *   put ours there     with a hard link, which never replaces a file that has appeared meanwhile
 *   look again         a program that had the old file open may still have written into it: that is kept as a copy of its own
 *
 * The name is missing for the few system calls in the middle. They run one right after the other in a worker thread, so a busy
 * app does not stretch that moment and a network drive that hangs does not freeze the window. If the computer stops right there,
 * the note is whole under the hidden name, and `rescueSetAside` puts it back once a listing of the folder shows it.
 *
 * Drives without hard links (exFAT, some network drives): look and rename, one right after the other. A gap of one system call
 * remains there.
 */

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { conflictCopyPath } = require('./conflict-copy.cjs')
const { publishNewFile } = require('./exclusive-publish.cjs')
const { retryWhileBusy } = require('./fs-retry.cjs')
const { replaceStep } = require('./replace-read-worker.cjs')

// Not `.fanotes-<pid>.<hex>.tmp`: old files of that name are deleted as leftovers, and this one can be the only copy.
const SET_ASIDE = /^\.fanotes-aside-[0-9a-f]{12}\.(.+)\.tmp$/u
const LONGEST_NAME = 255
const LOOKS = 4
const MOST_WORKERS = 4
/** A worker without work ends after this time; the next save starts another one. */
const IDLE_MS = 60_000

/** The name of the file an aside belongs to, or null. */
const setAsideOf = (name) => SET_ASIDE.exec(name)?.[1] ?? null

const asideFor = (target) => {
  const name = `.fanotes-aside-${crypto.randomBytes(6).toString('hex')}.${path.basename(target)}.tmp`
  return Buffer.byteLength(name) > LONGEST_NAME ? null : path.join(path.dirname(target), name)
}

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

/** Drives (`dev`) that refused a hard link: nothing is set aside there again, it would only leave the name free for nothing. */
const withoutLinks = new Set()

/** What is under the hidden name becomes a note of its own beside `target`. Not possible now: it stays, a listing finds it. */
const keepAsCopy = async (aside, target) => {
  const first = conflictCopyPath(target, require('node:os').hostname())
  const extension = path.extname(first)
  for (let count = 1; count < 100; count += 1) {
    const copy = count === 1 ? first : `${first.slice(0, -1 - extension.length)} ${count})${extension}`
    try {
      await publishNewFile(aside, copy)
      return copy
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  throw new Error('No free name for the other version of the file.')
}

const keepBeside = (aside, target) => keepAsCopy(aside, target).then(
  (copy) => console.warn('FaNotes: another program wrote a file while it was saved; its version was kept beside it:', JSON.stringify({ copy })),
  (error) => console.warn('FaNotes: another version of a file could not be kept as a copy yet:', JSON.stringify({ aside, error: String(error?.message ?? error) })),
)

/**
 * `look()`: the file as it is now (fs.Stats), null when there is none and none is expected, or it throws because the file is not
 * the version `temporary` was made from. It is asked again when the file changed after its answer. `setAside` false: a folder no
 * listing shows, where nobody would find a file set aside.
 */
async function replaceRead(temporary, target, look, { setAside = true, step = runStep } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const now = await look()
    if (!now) {
      try { return await publishNewFile(temporary, target) } catch (error) {
        if (error?.code === 'EEXIST' && attempt < LOOKS) continue
        throw error
      }
    }
    const aside = setAside && !withoutLinks.has(now.dev) ? asideFor(target) : null
    const { ino, size, mtimeMs } = now
    // The last time without a comparison: a drive that reports another time or number at every look, and the bytes were the same.
    const result = await retryWhileBusy(() => step({ temporary, target, aside, since: attempt < LOOKS ? { ino, size, mtimeMs } : null }))
    if (result.kept) await keepBeside(aside, target)
    if (result.state === 'done') return
    // The refusal is no answer about the file: it does not use up a look.
    if (result.state === 'no-links' && !withoutLinks.has(now.dev)) attempt -= 1
    if (result.state === 'no-links') withoutLinks.add(now.dev)
  }
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * A file set aside that is still there after `patience`: the computer stopped in the middle, or the app did. Without a file in
 * its place it goes back there; else it is the version before, or one nobody has seen: kept as a copy unless it is the same.
 * Never replaces and never deletes anything that is not there twice. Returns what became of it.
 */
async function rescueSetAside(aside, { patience = 2000 } = {}) {
  const name = setAsideOf(path.basename(aside))
  if (!name) return null
  await wait(patience)
  const info = await fsp.lstat(aside).catch(() => null)
  if (!info?.isFile()) return null
  const target = path.join(path.dirname(aside), name)
  try {
    await publishNewFile(aside, target)
    return 'back'
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
  const there = await fsp.lstat(target)
  if (there.isFile() && there.size === info.size && (await fsp.readFile(aside)).equals(await fsp.readFile(target))) {
    await fsp.unlink(aside)
    return 'same'
  }
  await keepAsCopy(aside, target)
  return 'copy'
}

const rescuing = new Set()
/** For whoever lists a folder: `aside` is one of its files. Says once what happened, never fails. */
const noticeSetAside = (aside, options) => {
  if (rescuing.has(aside)) return
  rescuing.add(aside)
  void rescueSetAside(aside, options).then(
    (outcome) => { if (outcome) console.warn('FaNotes: a file was left aside in the middle of a save:', JSON.stringify({ outcome })) },
    (error) => console.warn('FaNotes: a file left aside could not be put back yet:', error?.message ?? error),
  ).finally(() => rescuing.delete(aside))
}

module.exports = { asideFor, noticeSetAside, replaceRead, rescueSetAside, setAsideOf }
