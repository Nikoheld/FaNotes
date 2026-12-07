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

/**
 * Starts the capture; resolves with the written file paths when it ended. Never throws: a profile that cannot be taken
 * is logged and the app goes on.
 * @param {object} options
 * @param {number} options.seconds
 * @param {string} options.directory  the logs folder
 * @param {() => import('electron').WebContents | null} [options.rendererContents]
 * @param {(message: string, detail?: object) => void} [options.log]
 */
async function captureProfile({ seconds, directory, rendererContents = () => null, log = () => undefined, inspector = require('node:inspector'), perfHooks = require('node:perf_hooks') }) {
  const written = []
  const stamp = stampOf(new Date())
  let session = null
  let loop = null
  let debuggerContents = null
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    session = new inspector.Session()
    session.connect()
    await postAsync(session, 'Profiler.enable')
    await postAsync(session, 'Profiler.setSamplingInterval', { interval: 500 })
    await postAsync(session, 'Profiler.start')
    loop = perfHooks.monitorEventLoopDelay({ resolution: 5 })
    loop.enable()
    try {
      debuggerContents = rendererContents()
      if (debuggerContents && !debuggerContents.isDestroyed()) {
        if (!debuggerContents.debugger.isAttached()) debuggerContents.debugger.attach('1.3')
        await debuggerContents.debugger.sendCommand('Profiler.enable')
        await debuggerContents.debugger.sendCommand('Profiler.start')
      } else {
        debuggerContents = null
      }
    } catch (error) {
      debuggerContents = null
      log('profile: the window profile could not start', { error: String(error?.message || error) })
    }
    log('profile: capturing', { seconds, directory })
    const startedAt = Date.now()
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    const main = await postAsync(session, 'Profiler.stop')
    const mainFile = path.join(directory, `fanotes-main-${stamp}.cpuprofile`)
    fs.writeFileSync(mainFile, JSON.stringify(main.profile), { mode: 0o600 })
    written.push(mainFile)
    loop.disable()
    if (debuggerContents && !debuggerContents.isDestroyed()) {
      try {
        const renderer = await debuggerContents.debugger.sendCommand('Profiler.stop')
        const rendererFile = path.join(directory, `fanotes-renderer-${stamp}.cpuprofile`)
        fs.writeFileSync(rendererFile, JSON.stringify(renderer.profile), { mode: 0o600 })
        written.push(rendererFile)
        debuggerContents.debugger.detach()
      } catch (error) {
        log('profile: the window profile could not be read', { error: String(error?.message || error) })
      }
    }
    const summaryFile = path.join(directory, `fanotes-profile-${stamp}.json`)
    fs.writeFileSync(summaryFile, `${JSON.stringify({
      seconds: Math.round((Date.now() - startedAt) / 1000),
      mainLoopDelayMs: { p50: loop.percentile(50) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 },
      platform: process.platform,
      electron: process.versions.electron,
    }, null, 2)}\n`, { mode: 0o600 })
    written.push(summaryFile)
    log('profile: written', { files: written })
  } catch (error) {
    log('profile: failed', { error: String(error?.message || error) })
  } finally {
    try { session?.disconnect() } catch { /* already closed */ }
    try { loop?.disable() } catch { /* already off */ }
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

module.exports = { requestedSeconds, captureProfile, installProfileSwitch, DEFAULT_SECONDS }
