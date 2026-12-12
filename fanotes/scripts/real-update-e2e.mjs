// Real update end-to-end driver (used by .github/workflows/real-update-e2e.yml).
//
// Unlike check-updater.cjs / check-background-update.cjs (fake GitHub server,
// throwaway keys) this drives a REAL published FaNotes build, installed from
// its GitHub release, through the REAL update path: production signing key,
// real GitHub release assets, the real install helpers. It contains no test
// hook for the app: the installed build is started with ordinary Chromium
// switches (--user-data-dir, --remote-debugging-port) and driven through the
// same preload API the Settings page uses.
//
// Scenarios (one fresh install of --from per run):
//   quit        in-app updater downloads; the window is closed; the update installs on quit
//   restart     in-app updater downloads; "restart to update" (installUpdate)
//   background  `--background-update` (the Scheduled Task / systemd timer route), no app running
//
// Afterwards: install-result ok with the expected version, the installed version
// (Windows registry / AppImage sha256 against the signed manifest), a clean
// start that stays up for --stay seconds, no failedInstall / install-attempt /
// retry-loop marker, and the signed manifest verified independently with the
// repository public key.
import './lib/test-run.cjs'
import { spawn, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { verifyManifest } = require(path.join(root, 'electron', 'updater.cjs'))

const args = (() => {
  const out = {}
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue
    const key = argv[i].slice(2)
    out[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true'
  }
  return out
})()
const need = (name) => {
  if (!args[name]) throw new Error(`Missing --${name}`)
  return args[name]
}
const scenario = need('scenario')
const channel = need('channel')
const expectVersion = need('expect')
const fromVersion = need('from')
const work = path.resolve(need('work'))
const logs = path.resolve(need('logs'))
const stay = Number(args.stay ?? 30)
const downloadTimeoutMs = Number(args['download-timeout'] ?? 15 * 60) * 1000
const windows = process.platform === 'win32'
const profile = path.join(work, 'profile')
const vault = path.join(work, 'vault')
const updatesDir = path.join(profile, 'updates')
let launcher = path.resolve(need('launcher'))
if (!['quit', 'restart', 'background'].includes(scenario)) throw new Error('Unknown scenario')
if (!['stable', 'beta'].includes(channel)) throw new Error('Unknown channel')

fs.mkdirSync(logs, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const logLine = (message) => {
  const line = `[${new Date().toISOString()}] ${message}`
  console.log(line)
  fs.appendFileSync(path.join(logs, 'driver.log'), `${line}\n`)
}
/** A GitHub API rate limit (403) on the update check is the runner's problem, not an updater failure: exit 75 lets the workflow retry. */
class RateLimited extends Error {}
const fail = (message) => {
  if (/HTTP 403/u.test(message) && /Updateprüfung|check/u.test(message)) throw new RateLimited(message)
  throw new Error(message)
}
const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// -- profile -------------------------------------------------------------

/** A throwaway profile that skips the first-run flow and selects the update channel. */
const seedProfile = () => {
  fs.rmSync(profile, { recursive: true, force: true })
  fs.mkdirSync(profile, { recursive: true })
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(profile, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: vault,
    settings: {
      updateChannel: channel,
      autoCheckUpdates: true,
      autoDownloadUpdates: true,
      installUpdatesOnQuit: true,
      backgroundUpdates: true,
      // A stable build moves Beta devices to Stable once per round unless this marker is set.
      channelAutoStableDoneAt: '2026.11.4',
    },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`)
}

// -- processes -----------------------------------------------------------

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer()
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
  server.on('error', reject)
})

const baseSwitches = () => [`--user-data-dir=${profile}`, ...(args['no-sandbox'] ? ['--no-sandbox'] : [])]

const launch = (extra, name) => {
  const out = fs.openSync(path.join(logs, `${name}.log`), 'a')
  const child = spawn(launcher, [...baseSwitches(), ...extra], { stdio: ['ignore', out, out], env: process.env, windowsHide: true })
  child.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  logLine(`started ${path.basename(launcher)} pid=${child.pid} (${name})`)
  return child
}

/** PIDs of every FaNotes process that uses this profile (the helper relaunches the app on its own). */
const instancePids = () => {
  const needle = `--user-data-dir=${profile}`
  if (windows) {
    // The relaunch started by a 2026.11.5 helper drops --user-data-dir (see the updater fix), so the
    // relaunched app is found by its one-shot --fanotes-updated-from switch as well.
    const updated = `--fanotes-updated-from=${fromVersion}`
    const script = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.Name -eq 'FaNotes.exe' -and ($_.CommandLine.Contains('${needle.replace(/'/gu, "''")}') -or $_.CommandLine.Contains('${updated}')) } | ForEach-Object { $_.ProcessId }`
    const text = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' })
    return text.split(/\s+/u).filter(Boolean).map(Number)
  }
  const pids = []
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      // Chromium rewrites its argv in place, so the NUL separators can become spaces.
      if (fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').includes(needle)) pids.push(Number(entry))
    } catch { /* gone */ }
  }
  return pids.filter((pid) => pid !== process.pid)
}

const diagnoseProcesses = (label) => {
  try {
    const text = windows
      ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'FaNotes*' } | ForEach-Object { \"$($_.ProcessId) parent=$($_.ParentProcessId) $($_.CommandLine)\" }"], { encoding: 'utf8' })
      : execFileSync('sh', ['-c', "ps -eo pid,ppid,stat,etimes,args | grep -i 'fanotes\\|appimage' | grep -v grep | cut -c1-260 || true"], { encoding: 'utf8' })
    logLine(`processes (${label}):\n${text.trim() || '(none)'}`)
  } catch (error) {
    logLine(`processes (${label}): listing failed: ${error.message}`)
  }
}

const killAll = async () => {
  for (let round = 0; round < 10; round += 1) {
    const pids = instancePids()
    if (pids.length === 0) break
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    }
    await sleep(1000)
  }
  await sleep(500)
}

// -- Chrome DevTools Protocol (Node's built-in WebSocket) ---------------------

const connectPage = async (port, timeoutMs = 90_000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      for (const target of targets.filter((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl)) {
        const client = await openSocket(target.webSocketDebuggerUrl)
        const ready = await client.evaluate("typeof window.fanotes === 'object' && typeof window.fanotes.getUpdateState === 'function'").catch(() => false)
        if (ready) return client
        client.close()
      }
    } catch { /* not up yet */ }
    if (Date.now() > deadline) fail('The FaNotes window did not come up (no DevTools page with the preload API).')
    await sleep(1000)
  }
}

const openSocket = (url) => new Promise((resolve, reject) => {
  const socket = new WebSocket(url)
  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message))
    else entry.resolve(message.result)
  })
  socket.addEventListener('close', () => { for (const entry of pending.values()) entry.reject(new Error('DevTools socket closed')) })
  socket.addEventListener('error', () => reject(new Error('DevTools socket error')))
  socket.addEventListener('open', () => resolve({
    close: () => socket.close(),
    evaluate: (expression) => new Promise((ok, bad) => {
      const id = ++nextId
      pending.set(id, {
        resolve: (result) => (result.exceptionDetails ? bad(new Error(result.exceptionDetails.text)) : ok(result.result.value)),
        reject: bad,
      })
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    }),
  }))
})

const startApp = async (name) => {
  const port = await freePort()
  const child = launch([`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], name)
  const page = await Promise.race([
    connectPage(port),
    child.exited.then((exit) => fail(`FaNotes exited during start (${JSON.stringify(exit)}).`)),
  ])
  return { child, page }
}

const updateState = (page) => page.evaluate('window.fanotes.getUpdateState()')

// -- signed manifest (checked independently of the app) ----------------------------

const verifySignedManifest = async () => {
  const platform = windows ? 'windows' : 'linux'
  const suffix = channel === 'beta' ? '-beta' : ''
  const url = `https://github.com/Nikoheld/FaNotes/releases/download/v${expectVersion}/FaNotes-update-${platform}-x64${suffix}.json`
  const response = await fetch(url)
  if (!response.ok) fail(`Manifest download failed (${response.status}): ${url}`)
  const manifest = await response.json()
  const publicKey = fs.readFileSync(path.join(root, 'electron', 'update-public-key.pem'), 'utf8')
  const verified = verifyManifest(manifest, fromVersion, publicKey, process.platform, undefined, channel, expectVersion)
  logLine(`signed manifest for ${verified.latestVersion} (${channel}) verified with the repository public key`)
  return verified.packages
}

// -- installed version -----------------------------------------------------

const installedWindows = () => {
  const script = "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName -like 'FaNotes*' } | ForEach-Object { $_.DisplayVersion + '|' + $_.InstallLocation }"
  const line = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim().split(/\r?\n/u)[0] ?? ''
  const [version, location] = line.split('|')
  return { version: version || null, location: location || null }
}

// -- run ---------------------------------------------------------------

const dumpLogs = () => {
  for (const name of ['install.log', 'background.log', 'background-status.json', 'install-result.json', 'install-attempt.json', 'helper-started.json', 'state.json', 'self-test.json']) {
    const file = path.join(updatesDir, name)
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, path.join(logs, `updates-${name}`))
    }
  }
}

const waitFor = async (what, timeoutMs, probe) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() > deadline) fail(`Timed out waiting for ${what}.`)
    await sleep(1500)
  }
}

/** The helper writes install-result.json when it has swapped (or rolled back). */
const waitForInstallResult = () => waitFor('install-result.json', 5 * 60_000, () => {
  const result = readJson(path.join(updatesDir, 'install-result.json'))
  if (!result) return null
  if (result.ok !== true) fail(`The install helper reported a failure: ${JSON.stringify(result)}`)
  if (result.version !== expectVersion) fail(`The helper installed ${result.version}, expected ${expectVersion}.`)
  return result
})

const main = async () => {
  seedProfile()
  const packages = await verifySignedManifest()
  logLine(`scenario=${scenario} from=${fromVersion} channel=${channel} expect=${expectVersion}`)
  if (windows) {
    const before = installedWindows()
    logLine(`installed before: ${before.version}`)
    if (before.version !== fromVersion) fail(`Expected the installed version ${fromVersion} before the update, found ${before.version}.`)
    // The per-user NSIS install does not always fill InstallLocation.
    launcher = path.join(before.location || path.join(process.env.LOCALAPPDATA, 'Programs', 'FaNotes'), 'FaNotes.exe')
    if (!fs.existsSync(launcher)) fail(`Installed FaNotes.exe not found at ${launcher}.`)
  }

  if (scenario === 'background') {
    const child = launch(['--background-update'], 'background')
    const exit = await Promise.race([child.exited, sleep(10 * 60_000).then(() => fail('--background-update did not finish in 10 minutes.'))])
    logLine(`--background-update exited ${JSON.stringify(exit)}`)
    const status = readJson(path.join(updatesDir, 'background-status.json'))
    logLine(`background status: ${JSON.stringify(status)}`)
    if (exit.code !== 0) fail(`--background-update exited with ${exit.code}: ${status?.message ?? ''} (check)`)
  } else {
    const { child, page } = await startApp('app-1')
    let state
    const deadline = Date.now() + downloadTimeoutMs
    let lastStatus = ''
    for (;;) {
      state = await updateState(page)
      if (state.status !== lastStatus) logLine(`updater status: ${state.status} latest=${state.latestVersion} channel=${state.updateChannel}`)
      lastStatus = state.status
      if (state.status === 'downloaded') break
      if (state.status === 'error') fail(`The in-app updater failed: ${state.error} (phase ${state.failedPhase})`)
      if (state.status === 'up-to-date') fail('The in-app updater found no newer version.')
      if (Date.now() > deadline) fail(`The in-app updater did not finish downloading (status ${state.status}, ${state.progress}).`)
      await sleep(2000)
    }
    if (state.latestVersion !== expectVersion) fail(`The updater offered ${state.latestVersion}, expected ${expectVersion}.`)
    logLine('update downloaded and verified by the app (signature, tag binding, size, SHA-256)')
    if (scenario === 'quit') page.evaluate('window.fanotes.requestClose()').catch(() => {})
    else page.evaluate('window.fanotes.installUpdate()').catch(() => {})
    const exit = await Promise.race([child.exited, sleep(2 * 60_000).then(() => fail('FaNotes did not close for the update within 2 minutes.'))])
    logLine(`app closed ${JSON.stringify(exit)}`)
  }

  const result = await waitForInstallResult()
  logLine(`install-result.json: ${JSON.stringify(result)}`)

  // The relaunch mode starts the new version itself; give it time, then it must be alive.
  if (scenario === 'restart') {
    await waitFor('the relaunched FaNotes', 90_000, () => instancePids().length > 0).catch((error) => { diagnoseProcesses('relaunch timeout'); throw error })
    diagnoseProcesses('after relaunch')
    logLine(`the helper relaunched FaNotes (pids ${instancePids().join(',')}); watching for ${stay}s`)
    await sleep(stay * 1000)
    if (instancePids().length === 0) fail(`The relaunched FaNotes closed within ${stay}s of the update.`)
    await killAll()
  }
  await sleep(3000)
  if (instancePids().length > 0) await killAll()

  if (windows) {
    const after = installedWindows()
    logLine(`installed after: ${after.version}`)
    if (after.version !== expectVersion) fail(`Installed version is ${after.version}, expected ${expectVersion}.`)
  } else {
    const hash = sha256(launcher)
    if (hash !== packages.appimage.sha256) fail(`The AppImage on disk (${hash}) is not the signed ${expectVersion} package (${packages.appimage.sha256}).`)
    logLine('AppImage on disk matches the signed manifest SHA-256')
  }

  // A normal start of the updated build: it must reach its window and stay up.
  if (instancePids().length > 0) fail(`FaNotes processes are still running before the verification start: ${instancePids().join(',')}`)
  for (const lock of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    logLine(`${lock}: ${fs.existsSync(path.join(profile, lock)) ? 'present' : 'absent'}`)
  }
  diagnoseProcesses('before the verification start')
  const { child, page } = await startApp('app-2')
  const state = await updateState(page)
  logLine(`updated app reports ${state.currentVersion}, status=${state.status}`)
  if (state.currentVersion !== expectVersion) fail(`The updated app reports ${state.currentVersion}, expected ${expectVersion}.`)
  for (let second = 0; second < stay; second += 2) {
    await sleep(2000)
    if (child.exitCode !== null || child.signalCode !== null) fail(`The updated FaNotes closed ${second + 2}s after launch (the 2026.11.4 failure mode).`)
    const live = await updateState(page).catch((error) => fail(`The updated FaNotes stopped answering: ${error.message}`))
    // An update check that fails on the network (GitHub's anonymous API limit on shared
    // runners) is not an install problem; the install markers below decide.
    if (live.status === 'error' && live.failedPhase !== 'check') logLine(`updater error in the updated app (phase ${live.failedPhase}): ${live.error}`)
  }
  const final = await updateState(page)
  logLine(`still running after ${stay}s; updater status=${final.status}`)
  for (const key of ['failedInstallVersion', 'installNotCompleted', 'rolledBack']) {
    if (final[key]) fail(`The updated app reports ${key}=${JSON.stringify(final[key])}.`)
  }
  page.close()
  // The app writes its state on quit; stop it the way a user would.
  await killAll()

  const persisted = readJson(path.join(updatesDir, 'state.json'))
  if (persisted?.failedInstall) fail(`state.json holds a failedInstall: ${JSON.stringify(persisted.failedInstall)}`)
  if (fs.existsSync(path.join(updatesDir, 'install-attempt.json'))) {
    // Consumed once the new version has started; a leftover means the attempt was never confirmed.
    fail('install-attempt.json is still present after the updated version started (retry loop marker).')
  }
  logLine('PASS')
}

main().then(() => process.exit(0), async (error) => {
  logLine(`FAIL: ${error.stack || error.message}`)
  dumpLogs()
  diagnoseProcesses('at failure')
  try { await killAll() } catch { /* best effort */ }
  process.exit(error instanceof RateLimited ? 75 : 1)
})
