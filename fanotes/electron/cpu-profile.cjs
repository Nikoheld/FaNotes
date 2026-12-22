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
/** A window that hangs answers nothing: the profile of the main process does not wait longer than this for it (three times
 * as long for its finished profile, which can be large). */
const WINDOW_MS = 5000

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

/** Asks the debugger of the window. Rejects after `ms`, or when `signal` says stop. */
function askWindow(contents, method, { signal, ms }) {
  return new Promise((resolve, reject) => {
    const settle = (work, value) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); work(value) }
    const stop = () => settle(reject, new Error('stopped'))
    const timer = setTimeout(() => settle(reject, new Error('The window does not answer.')), ms)
    if (signal?.aborted) { stop(); return }
    signal?.addEventListener('abort', stop, { once: true })
    contents.debugger.sendCommand(method).then((value) => settle(resolve, value), (error) => settle(reject, error))
  })
}

/**
 * Records for `seconds`, or until `signal` says stop: then the profilers are stopped at once and it resolves to null.
 * Resolves to `{ seconds, main, renderer, loop }`; `renderer` is null without a window. Throws when the main process cannot
 * be profiled.
 */
async function recordProfile({ seconds, rendererContents = () => null, signal, interval = 500, windowMs = WINDOW_MS, log = () => undefined, inspector = require('node:inspector'), perfHooks = require('node:perf_hooks') }) {
  const session = new inspector.Session()
  let loop = null
  let contents = null
  let attached = null
  const alive = () => contents && !contents.isDestroyed()
  try {
    session.connect()
    await postAsync(session, 'Profiler.enable')
    await postAsync(session, 'Profiler.setSamplingInterval', { interval })
    await postAsync(session, 'Profiler.start')
    loop = perfHooks.monitorEventLoopDelay({ resolution: 5 })
    loop.enable()
    try {
      contents = rendererContents()
      if (alive()) {
        if (!contents.debugger.isAttached()) { contents.debugger.attach('1.3'); attached = contents }
        await askWindow(contents, 'Profiler.enable', { signal, ms: windowMs })
        await askWindow(contents, 'Profiler.start', { signal, ms: windowMs })
      } else contents = null
    } catch (error) {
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
    let renderer = null
    if (alive()) {
      try { renderer = (await askWindow(contents, 'Profiler.stop', { signal, ms: 3 * windowMs })).profile } catch (error) { log('profile: the window profile could not be read', { error: String(error?.message || error) }) }
    }
    return signal?.aborted ? null : { seconds: Math.round((Date.now() - startedAt) / 1000), main, renderer, loop: { p50: loop.percentile(50) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 } }
  } finally {
    // Ends a profiler that still runs, too. One that was attached before (the developer tools) stays.
    if (attached && !attached.isDestroyed()) { try { attached.debugger.detach() } catch { /* already gone */ } }
    try { session.disconnect() } catch { /* already closed */ }
    try { loop?.disable() } catch { /* already off */ }
  }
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
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    log('profile: capturing', { seconds, directory })
    const { main, renderer, loop, seconds: took } = await recordProfile({ seconds, rendererContents, log, ...rest })
    write(`fanotes-main-${stamp}.cpuprofile`, JSON.stringify(main))
    if (renderer) write(`fanotes-renderer-${stamp}.cpuprofile`, JSON.stringify(renderer))
    write(`fanotes-profile-${stamp}.json`, `${JSON.stringify({ seconds: took, mainLoopDelayMs: loop, platform: process.platform, electron: process.versions.electron }, null, 2)}\n`)
    log('profile: written', { files: written })
  } catch (error) {
    log('profile: failed', { error: String(error?.message || error) })
  }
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
