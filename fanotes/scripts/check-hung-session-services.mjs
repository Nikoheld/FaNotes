// A D-Bus service that never answers must not freeze the desktop app (Linux). Chromium asks the accessibility bus when
// the first window is made and the keyring at the first safeStorage call, both with blocking calls: measured 25 s
// without a window, and 75 s of a frozen app with a hanging GNOME keyring.
//   1. The guard's rules (electron/linux-bus-guard.cjs) with a fake bus.
//   2. The real app under Xvfb on a private session bus where org.a11y.Bus, then the keyring, hang.
// `--no-app` runs part 1 only. Part 2 needs dbus-run-session, xvfb-run and a built dist/.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createProfile, electronBinary, root, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const self = fileURLToPath(import.meta.url)

if (process.argv[2] === '--hang') {
  // Child on the private bus: owns the names and never answers a call.
  const bus = await require('../electron/dbus-lite.cjs').connect({ handlers: new Proxy({}, { get: () => () => new Promise(() => undefined) }) })
  for (const name of process.argv.slice(3)) await bus.requestName(name)
  console.log('hanging')
  setInterval(() => undefined, 60_000)
  await new Promise(() => undefined)
}

const { createAccessibilityGuard, createKeyringGuard } = require('../electron/linux-bus-guard.cjs')
const never = () => new Promise(() => undefined)
const guardRun = async ({ ask, env = {}, budgetMs = 30 }) => {
  let enabled = 0
  const guard = createAccessibilityGuard({ env, ask, budgetMs, hasBus: () => true, enableAccessibility: () => { enabled += 1 } })
  guard.start()
  await guard.beforeFirstWindow()
  const during = env.ACCESSIBILITY_ENABLED
  guard.afterFirstWindow()
  await new Promise((resolve) => setTimeout(resolve, 60))
  return { during, after: env.ACCESSIBILITY_ENABLED, enabled }
}
const yes = { state: 'answer', values: [{ t: 'b', v: true }] }
assert.deepEqual(await guardRun({ ask: async () => yes }), { during: undefined, after: undefined, enabled: 0 }, 'a healthy bus: Chromium asks itself, as always')
assert.deepEqual(await guardRun({ ask: async () => ({ state: 'error' }) }), { during: undefined, after: undefined, enabled: 0 }, 'no such service: Chromium gets the same quick no')
assert.deepEqual(await guardRun({ ask: never }), { during: '0', after: undefined, enabled: 0 }, 'a hanging service is skipped, for the first window only')
assert.deepEqual(await guardRun({ ask: () => new Promise((resolve) => { setTimeout(() => resolve(yes), 60) }) }), { during: '0', after: undefined, enabled: 1 }, 'a late yes (a screen reader on a slow start) still switches accessibility on')
assert.deepEqual(await guardRun({ ask: never, env: { ACCESSIBILITY_ENABLED: '1' } }), { during: '1', after: '1', enabled: 0 }, "the user's own choice stays")

const asked = []
const keyring = (backend, answers) => createKeyringGuard({ platform: 'linux', safeStorage: { getSelectedStorageBackend: () => backend }, ask: async (request) => { asked.push(request.destination); return answers.shift() } })
const gnome = keyring('gnome_libsecret', [{ state: 'timeout' }, { state: 'answer', values: [] }])
assert.equal(await gnome.ready(), false)
assert.equal(gnome.blocked(), true)
assert.deepEqual([await gnome.ready(), gnome.blocked(), await gnome.ready()], [true, false, true], 'it is asked again, and a good answer is remembered')
assert.deepEqual(asked, ['org.freedesktop.secrets', 'org.freedesktop.secrets'])
assert.equal(await keyring('kwallet6', [{ state: 'error' }]).ready(), true, 'a missing service is for Chromium to say no to')
assert.equal(await keyring('basic_text', []).ready(), true, 'no keyring, no question')
console.log('  ok  guard rules')

const missing = ['dbus-run-session', 'xvfb-run'].filter((tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status !== 0)
if (process.argv.includes('--no-app') || process.platform !== 'linux') process.exit(0)
assert.deepEqual(missing, [], `needed for the app part: ${missing.join(', ')}`)

/** Starts the app next to hanging services. Resolves with its start phases and the longest freeze of the main process. */
const startApp = async (names, desktop, waitMs) => {
  const profile = createProfile('hung-services-')
  // A saved sync sign-in that only the keyring can open: the sync asks for it soon after the start.
  fs.mkdirSync(path.join(profile.userData, 'sync'), { recursive: true })
  for (const name of ['account.secret', 'device-keys.secret']) fs.writeFileSync(path.join(profile.userData, 'sync', name), `safe1:${Buffer.from('v11sealed-by-the-keyring').toString('base64')}`, { mode: 0o600 })
  const config = path.join(profile.temporary, 'bus.conf')
  fs.writeFileSync(config, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`)
  const probe = path.join(profile.temporary, 'probe.cjs')
  fs.writeFileSync(probe, `let last = Date.now(); let worst = 0
setInterval(() => { const now = Date.now(); if (now - last > worst) { worst = now - last; console.error('[probe] worst ' + worst) } last = now }, 50)`)
  const inner = `"${process.execPath}" "${self}" --hang ${names.join(' ')} & hang=$!; sleep 1.5; "${electronBinary}" -r "${probe}" "${root}" --no-sandbox; kill $hang`
  const env = { ...process.env, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime, XDG_CURRENT_DESKTOP: desktop, FANOTES_TEST_DIAG: '1' }
  delete env.DBUS_SESSION_BUS_ADDRESS
  const child = spawn('xvfb-run', ['-a', 'dbus-run-session', `--config-file=${config}`, '--', 'sh', '-c', inner], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
  try {
    const phases = await until(() => /\[test-diag\] start-phases (\{.*\})/u.exec(output)?.[1], `start with ${names.join(', ')} hanging\n${output.slice(-1500)}`, 90_000)
    await new Promise((resolve) => setTimeout(resolve, waitMs))
    const worst = Math.max(0, ...[...output.matchAll(/\[probe\] worst (\d+)/gu)].map((match) => Number(match[1])))
    return { phases: JSON.parse(phases), worst, output }
  } finally {
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ }
    profile.dispose()
  }
}

const limits = async (label, names, desktop, waitMs) => {
  const { phases, worst, output } = await startApp(names, desktop, waitMs)
  const shown = Object.fromEntries(Object.entries(phases).map(([phase, ms]) => [phase, Math.round(ms)]))
  // Without the guard: 25 s (accessibility) and 75 s (keyring). Half of the shorter one leaves room for a slow machine.
  assert.ok(phases.window - phases.ready < 12_000, `${label}: the window does not wait (${JSON.stringify(shown)})`)
  assert.ok(worst < 12_000, `${label}: the main process never froze (worst ${worst} ms)\n${output.slice(-1500)}`)
  for (const phase of ['ready', 'window', 'shell']) assert.ok(phases[phase] > 0, `the start measures ${phase}`)
  console.log(`  ok  ${label}: ${JSON.stringify(shown)}, longest freeze ${worst} ms`)
  return output
}
assert.match(await limits('hanging accessibility bus', ['org.a11y.Bus'], 'GNOME', 2_000), /org\.a11y\.Bus\) antwortet nicht/u)
// The sync asks for its sign-in a few seconds after the start, and the question itself has 25 s.
assert.match(await limits('hanging keyring', ['org.freedesktop.secrets'], 'GNOME', 35_000), /Schlüsselbund antwortet nicht/u)
console.log('hung session services ok')
