'use strict'

// A CPU profile on request, for "the UI stutters" reports. The shipped build has no inspector port
// (enableNodeCliInspectArguments is off, and an always-on port would be a hole), so the app profiles itself through
// `node:inspector` in-process, only when asked:
//   FANOTES_INSPECT=1 [FANOTES_PROFILE_SECONDS=30]   from the start of the app, for N seconds
//   --fanotes-profile[=N]                            the same as a command-line switch
//   kill -USR2 <pid>                                 (Linux, macOS) a capture of N seconds starting now
// Writes into the logs folder: fanotes-main-<stamp>.cpuprofile (the main process), fanotes-renderer-<stamp>.cpuprofile
// (the app window, through its debugger) and fanotes-profile-<stamp>.json (event-loop delay of the main process).
// The .cpuprofile files open in Chrome DevTools (Performance / JavaScript profiler) and in speedscope.

const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_SECONDS = 30
const MAX_SECONDS = 300
/** An agent does not wait longer than this for a window that hangs; the owner does, that window is what they look for. */
const WINDOW_MS = 3000

/** Seconds to profile from the command line and environment, or 0 when no profile was asked for. */
function requestedSeconds(argv = process.argv, env = process.env) {
  const clamp = (value) => Math.min(MAX_SECONDS, Math.max(5, Math.round(value)))
  const argument = argv.find((item) => item === '--fanotes-profile' || item.startsWith('--fanotes-profile='))
  if (argument) {
    const value = Number(argument.split('=')[1])
    return clamp(Number.isFinite(value) && value > 0 ? value : DEFAULT_SECONDS)
  }
  if (env.FANOTES_INSPECT === '1' || env.FANOTES_PROFILE === '1') {
    const value = Number(env.FANOTES_PROFILE_SECONDS)
    return clamp(Number.isFinite(value) && value > 0 ? value : DEFAULT_SECONDS)
  }
  return 0
}

const stampOf = (date) => date.toISOString().replace(/[:.]/gu, '-')

function postAsync(session, method, params) {
  return new Promise((resolve, reject) => session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))))
}

/** The owner's own captures that run, and the recordings for an agent, which give way to them (one window, one profiler). */
let captures = 0
const recordings = new Set()

/**
 * Records for `seconds`, or until `signal` says stop: then the profilers are stopped at once, whatever the window does, and
 * it resolves to null. Resolves to `{ seconds, main, renderer, loop }`; `renderer` is null without a window, and when the
 * window does not answer within `windowMs`. `onMain(profile)` gets the profile of the main process before the window is
 * asked for its own. `alone`: leaves out a window whose debugger somebody else uses. Throws when the main process cannot be
 * profiled.
 */
async function record({ seconds, rendererContents = () => null, signal, interval = 500, windowMs = Infinity, onMain = () => undefined, alone = false, log = () => undefined, inspector = require('node:inspector'), perfHooks = require('node:perf_hooks') }) {
  const session = new inspector.Session()
  let loop = null
  let contents = null
  let attached = false
  const alive = () => contents && !contents.isDestroyed()
  const release = () => {
    if (!attached) return
    attached = false
    try { if (alive()) contents.debugger.detach() } catch { /* already gone */ }
  }
  const ask = (method) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('stopped')); return }
    const settle = (work, value) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); work(value) }
    const stop = () => settle(reject, new Error('stopped'))
    const timer = Number.isFinite(windowMs) ? setTimeout(() => settle(reject, new Error('The window does not answer.')), windowMs) : undefined
    signal?.addEventListener('abort', stop, { once: true })
    contents.debugger.sendCommand(method).then((value) => settle(resolve, value), (error) => settle(reject, error))
  })
  try {
    session.connect()
    await postAsync(session, 'Profiler.enable')
    await postAsync(session, 'Profiler.setSamplingInterval', { interval })
    await postAsync(session, 'Profiler.start')
    loop = perfHooks.monitorEventLoopDelay({ resolution: 5 })
    loop.enable()
    try {
      contents = rendererContents()
      if (alive() && !(alone && contents.debugger.isAttached())) {
        if (!contents.debugger.isAttached()) { contents.debugger.attach('1.3'); attached = true }
        await ask('Profiler.enable')
        await ask('Profiler.start')
      } else contents = null
    } catch (error) {
      release()
      contents = null
      log('profile: the window profile could not start', { error: String(error?.message || error) })
    }
    const startedAt = Date.now()
    if (!signal?.aborted) await new Promise((resolve) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, seconds * 1000)
      signal?.addEventListener('abort', done, { once: true })
    })
    if (signal?.aborted) return null
    const { profile: main } = await postAsync(session, 'Profiler.stop')
    loop.disable()
    const took = Math.round((Date.now() - startedAt) / 1000)
    onMain(main)
    let renderer = null
    if (alive()) {
      try { renderer = (await ask('Profiler.stop')).profile } catch (error) { log('profile: the window profile could not be read', { error: String(error?.message || error) }) }
    }
    return signal?.aborted ? null : { seconds: took, main, renderer, loop: { p50: loop.percentile(50) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 } }
  } finally {
    // Ends a profiler that still runs, too. A debugger that was attached before stays.
    release()
    try { session.disconnect() } catch { /* already closed */ }
    try { loop?.disable() } catch { /* already off */ }
  }
}

/**
 * For an agent (audit/live-answers.cjs): `record`, but the owner goes first. Resolves to null while the owner records, and
 * as soon as the owner begins to.
 */
async function recordProfile({ signal, ...options }) {
  if (captures) return null
  const control = new AbortController()
  const own = { stop: () => control.abort() }
  own.done = record({ windowMs: WINDOW_MS, alone: true, ...options, signal: signal ? AbortSignal.any([signal, control.signal]) : control.signal }).finally(() => { recordings.delete(own) })
  recordings.add(own)
  return own.done
}

/**
 * Starts the capture; resolves with the written file paths when it ended. Never throws: a profile that cannot be taken
 * is logged and the app goes on.
 * @param {object} options
 * @param {number} options.seconds
 * @param {string} options.directory  the logs folder
 * @param {() => import('electron').WebContents | null} [options.rendererContents]
 * @param {(message: string, detail?: object) => void} [options.log]
 */
async function captureProfile({ seconds, directory, rendererContents = () => null, log = () => undefined, ...rest }) {
  const written = []
  const stamp = stampOf(new Date())
  const write = (name, text) => { const file = path.join(directory, name); fs.writeFileSync(file, text, { mode: 0o600 }); written.push(file) }
  captures += 1
  let first = true
  const giveWay = () => { if (first) captures -= 1; first = false }
  try {
    await Promise.allSettled([...recordings].map((own) => { own.stop(); return own.done }))
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    log('profile: capturing', { seconds, directory })
    // The main process first: a window that hangs is the reason for many a profile, and the app may be killed then.
    const { renderer, loop, seconds: took } = await record({ seconds, rendererContents, log, ...rest, onMain: (main) => {
      write(`fanotes-main-${stamp}.cpuprofile`, JSON.stringify(main))
      // From here on only the window is waited for, and nobody else gets that one (`alone`).
      giveWay()
    } })
    if (renderer) write(`fanotes-renderer-${stamp}.cpuprofile`, JSON.stringify(renderer))
    write(`fanotes-profile-${stamp}.json`, `${JSON.stringify({ seconds: took, mainLoopDelayMs: loop, platform: process.platform, electron: process.versions.electron }, null, 2)}\n`)
    log('profile: written', { files: written })
  } catch (error) {
    log('profile: failed', { error: String(error?.message || error) })
  } finally { giveWay() }
  return written
}

/** Wires the switches. Returns whether a capture started right away. */
function installProfileSwitch({ app, getWindow, argv = process.argv, env = process.env, log }) {
  const directory = () => { try { return app.getPath('logs') } catch { return path.join(app.getPath('userData'), 'logs') } }
  let running = false
  const run = (seconds) => {
    if (running) return
    running = true
    void captureProfile({ seconds, directory: directory(), rendererContents: () => getWindow()?.webContents ?? null, log })
      .finally(() => { running = false })
  }
  const seconds = requestedSeconds(argv, env)
  if (process.platform !== 'win32') process.on('SIGUSR2', () => run(requestedSeconds(argv, env) || DEFAULT_SECONDS))
  if (seconds > 0) {
    // After the window exists, so the window profile is part of it.
    app.whenReady().then(() => setTimeout(() => run(seconds), 3000)).catch(() => undefined)
    return true
  }
  return false
}

module.exports = { requestedSeconds, captureProfile, recordProfile, installProfileSwitch, DEFAULT_SECONDS }
