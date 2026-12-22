'use strict'

// Every tool call runs in a worker thread of the process the agent started: never in the app, one at a time, and with an
// end. A call that does not stop in time (a hostile file, a dead network drive) takes the worker with it; the next call
// gets a new one. A call can be ended from outside (`signal`): the answer comes at once, the tool stops at its next file.

const path = require('node:path')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { failure, failureOf } = require('./core.cjs')

const WAITING = 8
/** Room for a tool to end by itself after its time is over. */
const GRACE_MS = 5000
/** The same for a call nobody waits for any more. */
const STOP_MS = 1000

if (!isMainThread && workerData?.fanotesAudit === true) {
  const reader = require('./reader.cjs').createReader({ userData: workerData.userData })
  const stop = new Int32Array(workerData.stop)
  parentPort.on('message', async ({ id, name, args, budgetMs }) => {
    let answer
    try { answer = await reader.run(name, args, { budgetMs, stopped: () => Atomics.load(stop, 0) === id }) } catch (error) { answer = failureOf(error) }
    parentPort.postMessage({ id, answer })
  })
}

function createRunner({ userData, budgetMs = 25_000, graceMs = GRACE_MS, stopMs = STOP_MS }) {
  let worker = null
  let running = null
  const queue = []
  let number = 0
  /** The number of the call that is to end. */
  const stop = new Int32Array(new SharedArrayBuffer(4))

  const end = (answer) => { const { done, timer } = running; clearTimeout(timer); running = null; done(answer); next() }
  const kill = (answer) => { const own = worker; worker = null; void own?.terminate(); end(answer) }
  const begin = () => {
    const own = new Worker(path.join(__dirname, 'runner.cjs'), { stdout: true, stderr: true, workerData: { fanotesAudit: true, userData, stop: stop.buffer }, resourceLimits: { maxOldGenerationSizeMb: 2048 } })
    // What a library prints would end up between the answers of MCP.
    own.stdout.resume()
    own.stderr.resume()
    own.on('message', ({ id, answer }) => { if (worker === own && running?.id === id) { own.unref(); end(answer) } })
    const lost = (error) => { if (worker !== own) return; worker = null; if (running) end(failure('failed', error?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'The tool needed too much memory.' : undefined)) }
    own.on('error', lost)
    own.on('exit', () => lost())
    return own
  }
  const next = () => {
    if (running || !queue.length) return
    const { name, args, done } = queue.shift()
    worker ??= begin()
    worker.ref()
    const id = (number = (number % 0x7fffffff) + 1)
    running = { id, done, timer: setTimeout(() => kill(failure('timeout')), budgetMs + graceMs) }
    worker.postMessage({ id, name, args, budgetMs })
  }
  /** `code` says why. The one who asked hears it at once; what was read stays for the next call when the tool stops soon. */
  const cancel = (done, code) => {
    const at = queue.findIndex((item) => item.done === done)
    if (at >= 0) queue.splice(at, 1)
    else if (running?.done === done) {
      Atomics.store(stop, 0, running.id)
      clearTimeout(running.timer)
      running.timer = setTimeout(() => kill(null), stopMs)
    }
    done(failure(code))
  }
  return {
    /** `signal.reason`: the code of the answer (core.cjs ERRORS). */
    call: (name, args, { signal } = {}) => new Promise((resolve) => {
      if (signal?.aborted) { resolve(failure(signal.reason)); return }
      if (queue.length >= WAITING) { resolve(failure('busy')); return }
      const aborted = () => cancel(done, signal.reason)
      // Only the first answer counts: a cancelled call can still get one from the worker.
      const done = (answer) => { signal?.removeEventListener('abort', aborted); resolve(answer) }
      signal?.addEventListener('abort', aborted, { once: true })
      queue.push({ name, args, done })
      next()
    }),
    /** Ends a call that still runs, so that nothing keeps the process open. */
    close: async () => {
      const own = worker
      worker = null
      for (const { done } of queue.splice(0)) done(failure('failed'))
      if (running) end(failure('failed'))
      await own?.terminate()
    },
  }
}

module.exports = { createRunner }
