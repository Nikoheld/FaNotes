'use strict'

// Every tool call runs in a worker thread of the process the agent started: never in the app, one at a time, and with an
// end. A call that does not stop in time (a hostile file, a dead network drive) takes the worker with it; the next call
// gets a new one.

const path = require('node:path')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')
const { failure, failureOf } = require('./core.cjs')

const WAITING = 8
/** Room for a tool to end by itself after its time is over. */
const GRACE_MS = 5000

if (!isMainThread && workerData?.fanotesAudit === true) {
  const reader = require('./reader.cjs').createReader({ userData: workerData.userData })
  parentPort.on('message', async ({ id, name, args, budgetMs }) => {
    let answer
    try { answer = await reader.run(name, args, { budgetMs }) } catch (error) { answer = failureOf(error) }
    parentPort.postMessage({ id, answer })
  })
}

function createRunner({ userData, budgetMs = 25_000, graceMs = GRACE_MS }) {
  let worker = null
  let running = null
  const queue = []
  let number = 0

  const end = (answer) => { const { done, timer } = running; clearTimeout(timer); running = null; done(answer); next() }
  const begin = () => {
    const own = new Worker(path.join(__dirname, 'runner.cjs'), { stdout: true, stderr: true, workerData: { fanotesAudit: true, userData }, resourceLimits: { maxOldGenerationSizeMb: 2048 } })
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
    const id = (number += 1)
    running = { id, done, timer: setTimeout(() => { const own = worker; worker = null; void own?.terminate(); end(failure('timeout')) }, budgetMs + graceMs) }
    worker.postMessage({ id, name, args, budgetMs })
  }
  return {
    call: (name, args) => new Promise((done) => {
      if (queue.length >= WAITING) { done(failure('busy')); return }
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
