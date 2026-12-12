// The sync's note worker (src/lib/sync/noteWorker.ts) in plain Node, so the engine's checks can run through it:
//   node --import ./scripts/lib/note-worker-shim.mjs scripts/check-sync.mjs
// Installs a `Worker` that runs the real worker module in a worker thread without a DOM, and makes the client send
// everything through it, however small. `FANOTES_NOTE_WORKER_CRASH=<n>` ends the thread at every n-th message instead
// of answering: the work must then be done by the caller with the same result.
import { Worker as Thread } from 'node:worker_threads'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const bundled = await build({ entryPoints: [path.join(root, 'src/lib/sync/noteWorker.ts')], bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'error', loader: { '.json': 'json' } })
const code = `
const { parentPort, workerData } = require('node:worker_threads')
for (const name of ['document', 'window', 'DOMParser']) if (name in globalThis) throw new Error(name + ' must not exist here')
globalThis.self = globalThis
self.postMessage = (message, options) => parentPort.postMessage(message, options?.transfer)
if (workerData.now) { const now = workerData.now; const Real = Date; globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(now) } static now() { return now } }; Math.random = () => 0.5 }
let seen = 0
${bundled.outputFiles[0].text}
parentPort.on('message', (data) => {
  seen += 1
  if (workerData.crash && seen % workerData.crash === 0) process.exit(7)
  if (workerData.mute) return
  self.onmessage({ data })
})
`

export const noteWorkerStats = { started: 0, messages: 0, crashed: 0, results: 0 }
/** `now`: a fixed clock (and no randomness) in the worker. `mute`: never answers. `crash`: see above. `onRun(name)`: called as a piece of work starts. */
export const noteWorkerOptions = { now: 0, mute: false, crash: Number(process.env.FANOTES_NOTE_WORKER_CRASH) || 0, onRun: null }

globalThis.Worker = class {
  constructor() {
    noteWorkerStats.started += 1
    this.thread = new Thread(code, { eval: true, workerData: { ...noteWorkerOptions, onRun: null } })
    this.thread.unref()
    this.thread.on('message', (data) => { if (data.type === 'done') noteWorkerStats.results += 1; this.onmessage?.({ data }) })
    this.thread.on('error', (error) => this.onerror?.({ message: error.message }))
    this.thread.on('exit', (exit) => { if (exit === 7) { noteWorkerStats.crashed += 1; this.onerror?.({ message: 'exit 7' }) } })
  }
  postMessage(message, transfer) { noteWorkerStats.messages += 1; this.thread.postMessage(message, transfer); if (message.type === 'run') noteWorkerOptions.onRun?.(message.name) }
  terminate() { void this.thread.terminate() }
}
globalThis.fanotesSyncInlineBytes = 0
if (process.env.FANOTES_NOTE_WORKER_REPORT) process.on('exit', () => console.log(`note worker: ${JSON.stringify(noteWorkerStats)}`))
