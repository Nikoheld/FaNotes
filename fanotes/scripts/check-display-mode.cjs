'use strict'

// X11 or native Wayland on Linux: the decision (environment in, flags out), the state files, the bash launcher that the
// AppImage and the Arch package share (it must fall back to X11 by itself), and the Hyprland scale reading.
require('./lib/test-run.cjs')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const mode = require('../electron/display-mode.cjs')
const preflight = require('../electron/startup-preflight.cjs')

const root = path.resolve(__dirname, '..')
const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-display-'))
const cleanup = () => fs.rmSync(scratch, { recursive: true, force: true })
process.on('exit', cleanup)

const resolve = (input) => mode.resolveDisplayMode({ platform: 'linux', ...input })
const HYPR = { WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 'sig', XDG_CURRENT_DESKTOP: 'Hyprland' }

// ---- the decision table -------------------------------------------------------------------------------------------
assert.equal(mode.resolveDisplayMode({ platform: 'win32' }).platform, null, 'only Linux')
assert.equal(resolve({ env: {} }).platform, 'x11', 'no Wayland display: X11')
assert.equal(resolve({ env: { DISPLAY: ':0' } }).platform, 'x11')
assert.equal(resolve({ env: { WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'GNOME' } }).platform, 'x11', 'auto leaves GNOME, KDE and Sway on what they had')
assert.equal(resolve({ env: { WAYLAND_DISPLAY: 'wayland-1', XDG_CURRENT_DESKTOP: 'sway' } }).platform, 'x11')
assert.equal(resolve({ env: HYPR }).platform, mode.AUTO_HYPRLAND_WITHOUT_PEN, 'Hyprland without a pen: native Wayland (sharp at every scale)')
assert.equal(resolve({ env: HYPR }).platform, 'wayland')
assert.equal(resolve({ env: HYPR, penPresent: true }).platform, mode.AUTO_HYPRLAND_WITH_PEN, 'a pen laptop follows the one constant that says where pen input is proven')
assert.equal(resolve({ env: HYPR, penPresent: true }).reason, 'auto-hyprland-pen')
assert.equal(resolve({ env: { WAYLAND_DISPLAY: 'x', XDG_CURRENT_DESKTOP: 'Hyprland' } }).platform, 'wayland', 'the desktop name is enough without the signature')
// The person's choice
assert.equal(resolve({ env: HYPR, penPresent: true, preference: 'wayland' }).platform, 'wayland')
assert.equal(resolve({ env: HYPR, preference: 'x11' }).platform, 'x11')
assert.equal(resolve({ env: { WAYLAND_DISPLAY: 'w' }, preference: 'wayland' }).platform, 'wayland', 'Wayland on request on any desktop')
assert.equal(resolve({ env: HYPR, preference: 'bogus' }).platform, 'wayland', 'an unknown setting counts as auto')
assert.equal(resolve({ env: { ...HYPR, FANOTES_OZONE_PLATFORM: 'x11' }, preference: 'wayland' }).platform, 'x11', 'the environment beats the setting')
assert.equal(resolve({ env: { ...HYPR, FANOTES_OZONE_PLATFORM: 'wayland' }, penPresent: true }).source, 'env')
assert.equal(resolve({ env: { ...HYPR, FANOTES_OZONE_PLATFORM: 'auto' }, preference: 'x11' }).platform, 'wayland', 'auto in the environment is auto')
assert.equal(resolve({ env: { FANOTES_OZONE_PLATFORM: 'wayland' }, preference: 'wayland' }).platform, 'x11', 'Wayland needs a Wayland display')
// Command line wins; headless is never touched
assert.deepEqual(resolve({ env: HYPR, argv: ['x', '--ozone-platform=x11'] }), { platform: 'x11', source: 'cli', reason: 'command-line' })
assert.equal(resolve({ env: { DISPLAY: ':0' }, argv: ['x', '--ozone-platform-hint=wayland'] }).platform, 'x11', 'a hint without a display cannot work')
assert.equal(resolve({ env: HYPR, argv: ['x', '--ozone-platform=headless'] }).platform, 'headless', 'the background updater stays headless')
assert.equal(resolve({ env: HYPR, argv: ['x', '--ozone-platform-hint=x11', '--ozone-platform=wayland'] }).platform, 'wayland', '--ozone-platform beats the hint')
// A failed Wayland start is not tried again by itself
assert.equal(resolve({ env: HYPR, failed: true }).platform, 'x11')
assert.equal(resolve({ env: HYPR, failed: true }).reason, 'wayland-failed-before')
assert.equal(resolve({ env: HYPR, failed: true, preference: 'wayland' }).platform, 'x11', 'even when chosen: the person is never locked out')
assert.equal(resolve({ env: { ...HYPR, FANOTES_OZONE_PLATFORM: 'wayland' }, failed: true }).platform, 'wayland', 'but the environment can ask for another try')
assert.equal(resolve({ env: HYPR, failed: true, preference: 'x11' }).platform, 'x11')

// Flags out
assert.deepEqual(mode.displayLaunchPlan('wayland').argv, ['--ozone-platform=wayland', '--ozone-platform-hint=wayland'])
assert.equal(mode.displayLaunchPlan('wayland').env.ELECTRON_OZONE_PLATFORM_HINT, 'wayland')
assert.deepEqual(mode.displayLaunchPlan('anything').argv, ['--ozone-platform=x11', '--ozone-platform-hint=x11'])

// Pen detection reads /proc/bus/input/devices
const proc = (...names) => names.map((name) => `I: Bus=0003\nN: Name="${name}"\nH: Handlers=event5\n`).join('\n')
assert.equal(mode.penPresentInProc(proc('Wacom Intuos Pro M Pen', 'Power Button')), true)
assert.equal(mode.penPresentInProc(proc('ELAN9008:00 04F3:2C82 Stylus')), true, 'a pen digitizer in a convertible')
assert.equal(mode.penPresentInProc(proc('HUION Tablet_H610PRO Pen')), true)
assert.equal(mode.penPresentInProc(proc('SYNA8004:00 06CB:CD8B Touchpad', 'AT Translated Set 2 keyboard', 'Logitech USB Mouse', 'ELAN Touchscreen')), false, 'touchpad, keyboard, mouse and a plain touchscreen are no pen')
assert.equal(mode.penPresentInProc(''), false)

// ---- state files --------------------------------------------------------------------------------------------------
const state = path.join(scratch, 'FaNotes')
assert.deepEqual(mode.readDisplayState(state), { preference: null, trials: [], failed: null })
assert.equal(mode.setDisplayPreference(state, 'wayland'), true)
assert.equal(mode.readDisplayState(state).preference, 'wayland')
assert.equal(mode.setDisplayPreference(state, 'sideways'), false)
mode.beginTrial(state, 424242, 1_000_000)
assert.deepEqual(mode.readDisplayState(state).trials, [{ pid: 424242, at: 1000, file: 'display-trial.424242' }], 'one file per start')
assert.equal(mode.trialLeftBehind(mode.readDisplayState(state), 1010, () => true), false, 'a running start is no failure')
assert.equal(mode.trialLeftBehind(mode.readDisplayState(state), 1010, () => false), false, 'a start that ended a moment ago may be a window that just closed')
assert.equal(mode.trialLeftBehind(mode.readDisplayState(state), 1000 + mode.TRIAL_DEAD_GRACE_S + 1, () => false), true, 'a start whose process is long gone never showed a window')
assert.equal(mode.trialLeftBehind(mode.readDisplayState(state), 1000 + mode.TRIAL_MAX_AGE_S + 1, () => true), true, 'a very old trial counts, a reused pid or not')
// Several starts at the same time: each settles only its own file
mode.beginTrial(state, 424243, 1_000_000)
assert.equal(mode.readDisplayState(state).trials.length, 2)
mode.confirmTrial(state, {}, 424242)
assert.deepEqual(mode.readDisplayState(state).trials.map((trial) => trial.pid), [424243], 'confirming one start leaves the other trial alone')
mode.markWaylandFailed(state, '43.1.0', 1_000_000, {}, 424244)
assert.deepEqual(mode.readDisplayState(state).trials.map((trial) => trial.pid), [424243], 'failing one start leaves the other trial alone')
mode.setDisplayPreference(state, 'auto')
assert.deepEqual(mode.readDisplayState(state).trials.map((trial) => trial.pid), [424243], 'choosing a mode does not touch a running start')
assert.equal(mode.ownTrialFile(state, { FANOTES_TRIAL_FILE: path.join(state, 'display-trial.77') }), path.join(state, 'display-trial.77'))
assert.equal(mode.ownTrialFile(state, { FANOTES_TRIAL_FILE: '/etc/passwd' }), null, 'a trial file outside the profile is never touched')
assert.equal(mode.ownTrialFile(state, { FANOTES_TRIAL_FILE: path.join(state, '..', 'display-trial.77') }), null)
mode.confirmTrial(state, {}, 424243)
assert.deepEqual(mode.readDisplayState(state).trials, [])
mode.markWaylandFailed(state, '43.1.0', 5_000_000)
assert.deepEqual(mode.readDisplayState(state).failed, { version: '43.1.0', at: 5000 })
assert.equal(mode.reconcileFailure(state, '43.1.0'), 'kept', 'the same Electron: still X11')
assert.equal(mode.reconcileFailure(state, '44.0.0'), 'cleared', 'a new Electron gets another chance')
assert.equal(mode.readDisplayState(state).failed, null)
fs.writeFileSync(path.join(state, 'display-failed'), '1 1234\n') // what the launcher writes
assert.equal(mode.reconcileFailure(state, '43.1.0'), 'stamped')
assert.equal(mode.readDisplayState(state).failed.version, '43.1.0')
mode.setDisplayPreference(state, 'x11')
assert.equal(mode.readDisplayState(state).failed, null, 'choosing a mode is a new try')
fs.symlinkSync('/etc/passwd', path.join(state, 'display-trial.5'))
assert.deepEqual(mode.readDisplayState(state).trials, [], 'a symlink is never followed')
fs.rmSync(path.join(state, 'display-trial.5'))

// decideDisplayMode reads the state from disk
const profile = path.join(scratch, 'profile')
fs.mkdirSync(profile)
mode.setDisplayPreference(profile, 'wayland')
const decided = mode.decideDisplayMode({ env: HYPR, argv: ['x'], dir: profile, platform: 'linux', readFile: () => '' })
assert.equal(decided.platform, 'wayland')
fs.writeFileSync(path.join(profile, 'display-trial.999999'), `wayland 999999 ${Math.floor(Date.now() / 1000) - 120}\n`)
const left = mode.decideDisplayMode({ env: HYPR, argv: ['x'], dir: profile, platform: 'linux', readFile: () => '', alive: () => false })
assert.equal(left.platform, 'x11', 'a left-behind trial falls back')
assert.equal(left.trialFailed, true)

// main.cjs side: when a restart is needed and with which flags
const fakeApp = { getPath: () => profile }
const bare = preflight.configureLinuxDisplay(fakeApp, { ...HYPR }, ['/electron', '/app', '--flag'], { dir: scratch, readFile: () => '' })
if (process.platform === 'linux') {
  assert.equal(bare.platform, 'wayland')
  assert.equal(bare.effective, 'wayland', 'a bare start on a Wayland session lands on Wayland by Chromium default')
  assert.equal(bare.relaunch, false)
  const sway = preflight.configureLinuxDisplay(fakeApp, { WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway' }, ['/electron', '/app'], { dir: scratch, readFile: () => '' })
  assert.equal(sway.platform, 'x11')
  assert.equal(sway.relaunch, true, 'started without the launcher on Wayland but X11 is wanted: one restart')
  assert.deepEqual(sway.relaunchArgs, ['/app', '--ozone-platform=x11', '--ozone-platform-hint=x11'])
  const applied = preflight.configureLinuxDisplay(fakeApp, { WAYLAND_DISPLAY: 'w', XDG_CURRENT_DESKTOP: 'sway', FANOTES_DISPLAY_APPLIED: '1', ELECTRON_OZONE_PLATFORM_HINT: 'x11' }, ['/electron', '/app', '--ozone-platform=x11'], { dir: scratch, readFile: () => '' })
  assert.equal(applied.relaunch, false, 'the launcher already did it: never a restart loop')
  assert.deepEqual(preflight.relaunchArgsFor('wayland', ['/e', '/app', '--ozone-platform=x11', '--ozone-platform-hint=x11', '--x']), ['/app', '--x', '--ozone-platform=wayland', '--ozone-platform-hint=wayland'])
  const explicit = preflight.configureLinuxDisplay(fakeApp, { ...HYPR }, ['/electron', '/app', '--ozone-platform=x11'], { dir: scratch, readFile: () => '' })
  assert.equal(explicit.platform, 'x11')
  assert.equal(explicit.relaunch, false, 'the person asked for it on the command line')
}

// ---- Hyprland scale: Lua configs and the running compositor ----------------------------------------------------------
assert.equal(preflight.parseHyprlandBoolOption('{"option":"xwayland:force_zero_scaling","int":1,"set":true}'), true)
assert.equal(preflight.parseHyprlandBoolOption('{"option":"xwayland:force_zero_scaling","int":0,"set":false}'), false)
assert.equal(preflight.parseHyprlandBoolOption('{"bool":true}'), true)
assert.equal(preflight.parseHyprlandBoolOption('{"custom":"true"}'), true)
assert.equal(preflight.parseHyprlandBoolOption('error'), null)
assert.equal(preflight.parseHyprlandBoolOption('[]'), null)
assert.equal(preflight.readHyprlandZeroScalingLive({}, () => '{"int":1}'), null, 'no Hyprland session: not asked')
assert.equal(preflight.readHyprlandZeroScalingLive({ HYPRLAND_INSTANCE_SIGNATURE: 's' }, (_env, option) => (option === 'xwayland:force_zero_scaling' ? '{"int":1}' : 'x')), true)
assert.equal(preflight.readHyprlandZeroScalingLive({ HYPRLAND_INSTANCE_SIGNATURE: 's' }, () => { throw new Error('no hyprctl') }), null)
const hyprDir = path.join(scratch, 'xdg', 'hypr')
fs.mkdirSync(hyprDir, { recursive: true })
const luaEnv = { HOME: scratch, XDG_CONFIG_HOME: path.join(scratch, 'xdg') }
fs.writeFileSync(path.join(hyprDir, 'hyprland.lua'), '-- force_zero_scaling = true (a comment)\nhl.config({ xwayland = { force_zero_scaling = true } })\n')
assert.equal(preflight.readHyprlandForceZeroScaling(luaEnv), true, 'Hyprland 0.55+ reads hyprland.lua')
fs.writeFileSync(path.join(hyprDir, 'hyprland.lua'), '--[[ force_zero_scaling = true ]]\nhl.config({ xwayland = { force_zero_scaling = false } })\n')
assert.equal(preflight.readHyprlandForceZeroScaling(luaEnv), false)
fs.writeFileSync(path.join(hyprDir, 'hyprland.conf'), 'force_zero_scaling = true\n')
assert.equal(preflight.readHyprlandForceZeroScaling(luaEnv), false, 'hyprland.lua wins over a leftover hyprland.conf')
fs.writeFileSync(path.join(hyprDir, 'hyprland.lua'), 'require("xwayland")\n')
fs.writeFileSync(path.join(hyprDir, 'xwayland.lua'), 'hl.config({ xwayland = { force_zero_scaling = true } })\n')
assert.equal(preflight.readHyprlandForceZeroScaling(luaEnv), true, 'a local Lua module is followed')
fs.writeFileSync(path.join(hyprDir, 'hyprland.lua'), 'require("../../../etc/outside")\n')
assert.equal(preflight.readHyprlandForceZeroScaling(luaEnv), false, 'a module outside the config folder is not read')
// Native Wayland needs none of it
const wayCommandLine = { appendSwitch() { throw new Error('no switch expected') }, getSwitchValue: () => '', hasSwitch: () => false }
if (process.platform === 'linux') {
  const wayResult = preflight.configureLinuxInputPlatform({ commandLine: wayCommandLine }, HYPR, () => { throw new Error('hyprctl must not run') }, { displayPlatform: 'wayland' })
  assert.equal(wayResult.ozone, 'wayland')
  assert.equal(wayResult.scaleFactor, null, 'Chromium scales through fractional-scale itself')
}

// ---- the bash launcher, run for real ----------------------------------------------------------------------------------
const bin = path.join(scratch, 'fanotes-bin')
// Stands in for Electron: prints its arguments and, per FAKE_*, confirms (removes the trial), crashes or exits.
fs.writeFileSync(bin, `#!/bin/bash
echo "$* | hint=\${ELECTRON_OZONE_PLATFORM_HINT:-} applied=\${FANOTES_DISPLAY_APPLIED:-}" >> "$LOG"
printf '%s\\x1f' "$@" >> "$LOG.args"; echo >> "$LOG.args"
dir="\${FANOTES_CONFIG_DIR}"
case " $* " in
  *" --mcp "*) tr 'a-z' 'A-Z'; exit 0 ;;
  *" --search "*) exit 3 ;;
esac
if [[ " $* " == *" --ozone-platform=wayland "* ]]; then
  case "\${FAKE_WAYLAND:-ok}" in
    ok) rm -f "$FANOTES_TRIAL_FILE" ;;
    gaveup) exit 75 ;;
    gaveupkill) echo "gaveup $$ 1" > "$FANOTES_TRIAL_FILE"; exit 137 ;;
    slow) sleep 1; rm -f "$FANOTES_TRIAL_FILE" ;;
    abort) exit 134 ;;
    fail) exit 1 ;;
    sigterm) exit 143 ;;
    sigkill) exit 137 ;;
    never) exit 0 ;;
  esac
fi
exit 0
`, { mode: 0o755 })
const launcher = path.join(scratch, 'launcher.sh')
fs.writeFileSync(launcher, preflight.linuxPackageLauncher(JSON.stringify(bin)), { mode: 0o755 })
const procRoot = path.join(scratch, 'procroot')
fs.mkdirSync(path.join(procRoot, 'bus', 'input'), { recursive: true })
const trialFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => /^display-trial/u.test(name)) : [])
const run = (env, args = [], { pen = false, wait = false, input = undefined } = {}) => {
  const dir = path.join(scratch, `cfg-${run.count += 1}`)
  const stateDir = env.STATE_DIR ?? dir
  fs.writeFileSync(path.join(procRoot, 'bus', 'input', 'devices'), pen ? 'N: Name="Wacom Intuos Pro M Pen"\n' : 'N: Name="Power Button"\n')
  const log = path.join(scratch, `log-${run.count}`)
  const { STATE_DIR: _ignored, ...rest } = env
  const done = spawnSync('bash', [launcher, ...args], {
    env: { PATH: process.env.PATH, FANOTES_TEST_RUN: '1', HOME: scratch, FANOTES_CONFIG_DIR: stateDir, FANOTES_PROC_ROOT: procRoot, LOG: log, ...rest },
    encoding: 'utf8',
    timeout: 20_000,
    input,
  })
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []
  return { status: done.status, stdout: done.stdout, stderr: done.stderr, lines, stateDir }
}
run.count = 0
// The launcher reads /proc through FANOTES_PROC_ROOT only for the sandbox check; the pen list uses it too.
const pick = (env, opts) => run({ ...env }, ['a.fanote'], opts)

let parallelPending = Promise.resolve()
let r = pick({})
assert.equal(r.status, 0, r.stderr)
assert.deepEqual(r.lines, ['--ozone-platform=x11 --ozone-platform-hint=x11 a.fanote | hint=x11 applied=1'], 'no Wayland display: X11 with the flags and the applied marker')
r = pick({ WAYLAND_DISPLAY: 'wayland-1', XDG_CURRENT_DESKTOP: 'GNOME' })
assert.match(r.lines[0], /^--ozone-platform=x11/u, 'GNOME stays on X11')
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's' })
assert.match(r.lines[0], /^--ozone-platform=wayland --ozone-platform-hint=wayland a\.fanote \| hint=wayland applied=1$/u, 'Hyprland without a pen: Wayland')
assert.equal(r.status, 0)
assert.equal(trialFiles(r.stateDir).length, 0, 'a confirmed start leaves no trial')
assert.equal(fs.existsSync(path.join(r.stateDir, 'display-failed')), false)
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's' }, { pen: true })
assert.match(r.lines[0], /^--ozone-platform=x11/u, 'Hyprland with a pen: X11 until pen input on Wayland is confirmed')
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FANOTES_OZONE_PLATFORM: 'wayland' }, { pen: true })
assert.match(r.lines[0], /^--ozone-platform=wayland/u, 'FANOTES_OZONE_PLATFORM=wayland on a pen laptop')
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FANOTES_OZONE_PLATFORM: 'x11' })
assert.match(r.lines[0], /^--ozone-platform=x11/u)
// the setting file, read by bash like by JS
const setting = path.join(scratch, 'cfg-setting')
fs.mkdirSync(setting)
fs.writeFileSync(path.join(setting, 'display-mode'), 'wayland\n')
r = pick({ WAYLAND_DISPLAY: 'wayland-1', STATE_DIR: setting }, { pen: true })
assert.match(r.lines[0], /^--ozone-platform=wayland/u, 'the setting wins over auto')
fs.writeFileSync(path.join(setting, 'display-mode'), 'x11\n')
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: setting })
assert.match(r.lines[0], /^--ozone-platform=x11/u)
// command line and headless pass through untouched
r = run({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's' }, ['--ozone-platform=x11', 'b'])
assert.deepEqual(r.lines, ['--ozone-platform=x11 b | hint= applied='], 'the person\'s own flag is passed on as it is')
r = run({ WAYLAND_DISPLAY: 'wayland-1' }, ['--background-update', '--ozone-platform=headless'])
assert.deepEqual(r.lines, ['--background-update --ozone-platform=headless | hint= applied='], 'the background update stays headless')

// A native Wayland start that dies returns to X11 by itself and remembers it
for (const [fake, code] of [['abort', 134], ['fail', 1]]) {
  r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: fake })
  assert.equal(r.status, 0, `${fake}: the person gets a running app, not an error (${r.stderr})`)
  assert.equal(r.lines.length, 2, `${fake}: tried Wayland, then X11`)
  assert.match(r.lines[0], /^--ozone-platform=wayland/u)
  assert.match(r.lines[1], /^--ozone-platform=x11 --ozone-platform-hint=x11 a\.fanote \| hint=x11 applied=1$/u)
  assert.match(r.stderr, new RegExp(`exit ${code}`, 'u'))
  assert.match(fs.readFileSync(path.join(r.stateDir, 'display-failed'), 'utf8'), /^1 \d+\n?$/u)
  assert.equal(trialFiles(r.stateDir).length, 0)
  // the next start goes straight to X11 and leaves the marker alone
  const next = run({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: r.stateDir }, ['a.fanote'])
  assert.deepEqual(next.lines.length, 1)
  assert.match(next.lines[0], /^--ozone-platform=x11/u)
  // FANOTES_OZONE_PLATFORM=wayland tries again (and falls back again when it still fails)
  const retry = run({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: r.stateDir, FANOTES_OZONE_PLATFORM: 'wayland', FAKE_WAYLAND: fake }, ['a.fanote'])
  assert.equal(retry.lines.length, 2)
}
// A user who ends the app before its window (SIGTERM) is no failure; neither is a normal exit
for (const fake of ['sigterm', 'never']) {
  r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: fake })
  assert.equal(r.lines.length, 1, `${fake}: no retry`)
  assert.equal(fs.existsSync(path.join(r.stateDir, 'display-failed')), false, `${fake}: not remembered as a failure`)
  assert.equal(trialFiles(r.stateDir).length, 0)
}
// A trial left by a dead process (the launcher was killed) is a failure of the previous start
const stale = path.join(scratch, 'cfg-stale')
fs.mkdirSync(stale)
fs.writeFileSync(path.join(stale, 'display-trial.2147483000'), `wayland 2147483000 ${Math.floor(Date.now() / 1000) - 120}\n`)
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: stale })
assert.match(r.lines[0], /^--ozone-platform=x11/u)
assert.equal(fs.existsSync(path.join(stale, 'display-failed')), true)
// A running start (a second window being opened) is left alone
const running = path.join(scratch, 'cfg-running')
fs.mkdirSync(running)
fs.writeFileSync(path.join(running, `display-trial.${process.pid}`), `wayland ${process.pid} ${Math.floor(Date.now() / 1000)}\n`)
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: running })
assert.match(r.lines[0], /^--ozone-platform=wayland/u)
assert.equal(fs.existsSync(path.join(running, 'display-failed')), false)
// A start that ended a moment ago (a second window that handed over to the first one) is not a failed start
const young = path.join(scratch, 'cfg-young')
fs.mkdirSync(young)
fs.writeFileSync(path.join(young, 'display-trial.2147483000'), `wayland 2147483000 ${Math.floor(Date.now() / 1000) - 2}\n`)
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: young })
assert.match(r.lines[0], /^--ozone-platform=wayland/u, 'a trial that ended two seconds ago does not make the next start X11')
assert.equal(fs.existsSync(path.join(young, 'display-failed')), false)
// The app gives up itself (no window in 25 s, GPU process lost): exit 75 and the launcher that still waits starts X11, once
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: 'gaveup' })
assert.equal(r.status, 0, r.stderr)
assert.equal(r.lines.length, 2, 'Wayland once, X11 once: exactly one more start')
assert.match(r.lines[1], /^--ozone-platform=x11 --ozone-platform-hint=x11 a\.fanote \| hint=x11 applied=1$/u)
assert.equal(fs.existsSync(path.join(r.stateDir, 'display-failed')), true)
assert.equal(trialFiles(r.stateDir).length, 0)
// ... even when the shutdown hangs and a helper has to kill the process (exit 137): the trial file says it gave up
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: 'gaveupkill' })
assert.equal(r.status, 0, r.stderr)
assert.equal(r.lines.length, 2, 'Wayland once, X11 once')
assert.equal(fs.existsSync(path.join(r.stateDir, 'display-failed')), true)
// a plain SIGKILL without that note (the person, the OOM killer) is no display failure
{
  const killed = path.join(scratch, 'cfg-killed')
  fs.writeFileSync(bin + '.k', '')
  const out = run({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: 'sigkill', STATE_DIR: killed }, ['a.fanote'])
  assert.equal(out.lines.length, 1)
  assert.equal(fs.existsSync(path.join(killed, 'display-failed')), false)
}
// Three launchers at once (three .md files opened from a file manager): nobody counts anybody else's start as a failure
{
  const shared = path.join(scratch, 'cfg-parallel')
  fs.mkdirSync(shared)
  const procParallel = path.join(scratch, 'procroot-parallel')
  fs.mkdirSync(path.join(procParallel, 'bus', 'input'), { recursive: true })
  fs.writeFileSync(path.join(procParallel, 'bus', 'input', 'devices'), 'N: Name="Power Button"\n')
  const children = [1, 2, 3].map((n) => new Promise((resolve) => {
    const log = path.join(scratch, `log-parallel-${n}`)
    const child = require('node:child_process').spawn('bash', [launcher, `n${n}.md`], {
      env: { PATH: process.env.PATH, FANOTES_TEST_RUN: '1', HOME: scratch, FANOTES_CONFIG_DIR: shared, FANOTES_PROC_ROOT: procParallel, LOG: log, WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: 'slow' },
      stdio: 'ignore',
    })
    child.on('exit', (code) => resolve({ code, log }))
  }))
  parallelPending = Promise.all(children).then((done) => {
    for (const one of done) {
      assert.equal(one.code, 0)
      const lines = fs.readFileSync(one.log, 'utf8').trim().split('\n')
      assert.equal(lines.length, 1, 'every parallel launcher started Wayland once and never fell back')
      assert.match(lines[0], /^--ozone-platform=wayland/u)
    }
    assert.equal(fs.existsSync(path.join(shared, 'display-failed')), false, 'parallel starts never write a failure')
    assert.equal(trialFiles(shared).length, 0, 'every start removed its own trial file')
  })
}
// One list of real device names, judged by JS and by the bash launcher alike
{
  const PEN_NAMES = ['Wacom Intuos Pro M Pen', 'Wacom HID 5116 Pen', 'ELAN9008:00 04F3:2C82 Stylus', 'HUION Tablet_H610PRO Pen', 'XP-PEN Artist 12 Pen', 'GAOMON Tablet', 'Microsoft Surface Pen', 'N-Trig DuoSense Pen', 'Wacom One by Wacom S Pen', 'UGEE S640 Tablet', 'VEIKK S640 Pen']
  const NOT_PEN_NAMES = ['SYNA8004:00 06CB:CD8B Touchpad', 'AT Translated Set 2 keyboard', 'Logitech USB Mouse', 'ELAN Touchscreen', 'Power Button', 'Lid Switch', 'Video Bus', 'Intel HID events', 'Intel HID 5 button array', 'Lenovo Yoga Tablet Mode Control', 'Dell Tablet Mode Switch', 'HP WMI hotkeys', 'Logitech Wireless Keyboard Consumer Control', 'Wacom Intuos Pro M Pen Touchpad', 'Integrated Camera: Integrated C', 'sof-hda-dsp Headphone', 'ThinkPad Extra Buttons', 'Apple Magic Trackpad', 'Asus WMI hotkeys']
  const viaBash = (name) => {
    fs.writeFileSync(path.join(procRoot, 'bus', 'input', 'devices'), `I: Bus=0003\nN: Name="${name}"\nH: Handlers=event5\n`)
    const done = spawnSync('bash', [launcher, 'a.fanote'], { env: { PATH: process.env.PATH, FANOTES_TEST_RUN: '1', HOME: scratch, FANOTES_CONFIG_DIR: path.join(scratch, 'cfg-pens'), FANOTES_PROC_ROOT: procRoot, LOG: path.join(scratch, 'log-pens'), WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's' }, encoding: 'utf8' })
    return /--ozone-platform=x11/u.test(fs.readFileSync(path.join(scratch, 'log-pens'), 'utf8').trim().split('\n').pop()) && done.status === 0
  }
  for (const name of PEN_NAMES) {
    assert.equal(mode.penPresentInProc(`N: Name="${name}"\n`), true, `JS: ${name} is a pen`)
    fs.rmSync(path.join(scratch, 'log-pens'), { force: true })
    assert.equal(viaBash(name), true, `bash: ${name} is a pen (Hyprland auto stays on X11)`)
  }
  for (const name of NOT_PEN_NAMES) {
    assert.equal(mode.penPresentInProc(`N: Name="${name}"\n`), false, `JS: ${name} is no pen`)
    fs.rmSync(path.join(scratch, 'log-pens'), { force: true })
    assert.equal(viaBash(name), false, `bash: ${name} is no pen (Hyprland auto starts Wayland)`)
  }
}
// Files named on the command line (paths with spaces and umlauts, several at once) arrive unchanged: in the first start,
// in the X11 start of a session without Wayland, and in the X11 restart after a failed Wayland start
{
  const files = ['/home/user/Notizen/Übung Mathe.md', '/tmp/a b/ä ö ü ß.md', 'x y.md', '--', '-weird name.md']
  const argsOf = (log) => fs.readFileSync(`${log}.args`, 'utf8').split('\n').filter(Boolean).map((line) => line.split('\x1f').slice(0, -1))
  const logOf = (n) => path.join(scratch, `log-${n}`)
  const tail = (argv) => argv.slice(argv.indexOf(files[0]))
  for (const [label, env] of [['no Wayland', {}], ['Hyprland, Wayland', { WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's' }], ['Wayland gives up (exit 75)', { WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: 'gaveup' }], ['Wayland aborts', { WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', FAKE_WAYLAND: 'abort' }]]) {
    const done = run(env, files)
    assert.equal(done.status, 0, `${label}: ${done.stderr}`)
    const starts = argsOf(logOf(run.count))
    assert.ok(starts.length >= 1 && starts.length <= 2, `${label}: at most Wayland, then X11`)
    for (const argv of starts) assert.deepEqual(tail(argv), files, `${label}: the files reach the app as they are`)
    assert.equal(starts.at(-1)[0].startsWith('--ozone-platform='), true)
  }
}
// Starts without a window take no part in the Wayland trial (Hyprland, no pen: the case that would start Wayland)
{
  const HYPR_ENV = { WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's' }
  // `FaNotes --mcp` is a stdio server: stdin and stdout reach the app, and the app is started as before (X11 flags)
  let w = run(HYPR_ENV, ['--mcp'], { input: '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n' })
  assert.equal(w.status, 0, w.stderr)
  assert.equal(w.stdout, '{"JSONRPC":"2.0","ID":1,"METHOD":"INITIALIZE"}\n', 'the MCP request reaches the app through the launcher and the answer comes back')
  assert.match(w.lines[0], /^--ozone-platform=x11 --ozone-platform-hint=x11 --mcp \|/u)
  assert.equal(trialFiles(w.stateDir).length, 0)
  // a search without a match ends with its own exit code, once, and is no failed display start
  for (const args of [['--search', 'nothing'], ['--search=nothing', '--json']]) {
    w = run(HYPR_ENV, args.includes('--search') ? args : ['--search', 'x'])
    assert.equal(w.status, 3, 'the exit code of the search is the exit code of the launcher')
    assert.equal(w.lines.length, 1, 'the search runs once')
    assert.equal(fs.existsSync(path.join(w.stateDir, 'display-failed')), false)
    assert.equal(trialFiles(w.stateDir).length, 0)
  }
  for (const flag of ['--background-update', '--os-search-service', '--fanotes-self-test']) {
    w = run(HYPR_ENV, [flag])
    assert.equal(w.lines.length, 1, `${flag} runs once`)
    assert.match(w.lines[0], /^--ozone-platform=x11 /u, `${flag} keeps the start from before native Wayland`)
    assert.equal(trialFiles(w.stateDir).length, 0)
  }
  // together with --ozone-platform=headless it stays headless
  w = run(HYPR_ENV, ['--background-update', '--ozone-platform=headless'])
  assert.deepEqual(w.lines, ['--background-update --ozone-platform=headless | hint= applied='])
  for (const argv of [['x', '--mcp'], ['x', '--search=a'], ['x', '--background-update'], ['x', '--os-search-service'], ['x', '--fanotes-self-test']]) {
    assert.deepEqual(resolve({ env: HYPR, argv }), { platform: 'x11', source: 'windowless', reason: 'windowless' })
  }
  assert.equal(mode.isWindowlessStart(['a.md', '--search']), true)
  assert.equal(mode.isWindowlessStart(['a.md', '--searching']), false)
}
// The generated launcher carries no carriage return
assert.equal(fs.readFileSync(path.join(root, 'packaging', 'fanotes-launcher.sh'), 'utf8').includes('\r'), false, 'a raw CR byte breaks bash')
assert.equal(preflight.linuxPackageLauncher('"x"').includes('\r'), false)
// An unwritable profile never blocks a start
r = pick({ WAYLAND_DISPLAY: 'wayland-1', HYPRLAND_INSTANCE_SIGNATURE: 's', STATE_DIR: '/proc/nonexistent/FaNotes' })
assert.equal(r.status, 0, r.stderr)
assert.ok(r.lines.length >= 1)
// No arguments under `set -u`
r = run({ WAYLAND_DISPLAY: 'wayland-1' }, [])
assert.equal(r.status, 0, r.stderr)

// ---- shipped files -----------------------------------------------------------------------------------------------------
const generated = spawnSync('node', [path.join(root, 'scripts', 'gen-linux-launcher.cjs'), '--check'], { encoding: 'utf8' })
assert.equal(generated.status, 0, generated.stderr)
const desktop = fs.readFileSync(path.join(root, 'packaging', 'fanotes.desktop'), 'utf8')
assert.match(desktop, /^Exec=fanotes %U$/mu, 'the desktop entry leaves the choice to the launcher')
assert.doesNotMatch(fs.readFileSync(path.join(root, 'electron', 'protocol-handler.cjs'), 'utf8'), /--ozone-platform/u)
assert.match(fs.readFileSync(path.join(root, 'packaging', 'PKGBUILD'), 'utf8'), /^_install_root='fanotes'$/mu, 'the generated launcher starts /opt/fanotes/fanotes')
const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
assert.match(mainSource, /confirmWaylandStart\(\)/u)
assert.match(mainSource, /did-finish-load', \(\) => confirmWaylandStart/u, 'a page that loaded confirms the start without a mapped window')
assert.match(mainSource, /BrowserWindow\.getAllWindows\(\)\.length > 0\) confirmWaylandStart/u, 'a window that exists is never restarted under the person')
assert.match(mainSource, /leaveForCertain\(displayMode\.WAYLAND_GAVE_UP_EXIT\)/u, 'the launcher that waits starts X11')
assert.match(mainSource, /kill -KILL \$\{process\.pid\}/u, 'a shutdown that hangs is ended by a helper')
assert.match(mainSource, /FANOTES_TEST_WAYLAND_TRIAL/u, 'tests can force the fall back in a packaged build')
assert.match(mainSource, /relaunchSelf\(app, \{ args: relaunchArgsFor\('x11'\) \}\)/u, 'a start without the launcher restarts from the AppImage file, not from its mount')
assert.match(mainSource, /startWaylandTrial\(\)/u)
assert.ok(fs.existsSync(path.join(root, 'docs', 'HYPRLAND.md')), 'docs/HYPRLAND.md describes the support')


;(async () => {
  await parallelPending
  const { linuxDisplayHint } = await import('../src/lib/linuxDisplay.ts')
  const base = { active: 'x11', hyprland: true, penPresent: false, mode: 'auto', monitorScale: 1.6, zeroScaling: false }
  assert.equal(linuxDisplayHint(base).zeroScalingHelp, true, 'a scaled Hyprland monitor on X11 without force_zero_scaling: show the line once')
  assert.equal(linuxDisplayHint(base).zeroScalingLines.length, 2)
  assert.match(linuxDisplayHint(base).zeroScalingLines[0].text, /force_zero_scaling = true/u)
  assert.equal(linuxDisplayHint({ ...base, monitorScale: 1 }).zeroScalingHelp, false, 'scale 1 is sharp anyway')
  assert.equal(linuxDisplayHint({ ...base, zeroScaling: true }).zeroScalingHelp, false)
  assert.equal(linuxDisplayHint({ ...base, active: 'wayland' }).zeroScalingHelp, false, 'native Wayland needs no config line')
  assert.equal(linuxDisplayHint({ ...base, hyprland: false }).zeroScalingHelp, false, 'only Hyprland has this option')
  assert.equal(linuxDisplayHint({ ...base, penPresent: true }).penAutoNote, true)
  assert.equal(linuxDisplayHint({ ...base, penPresent: true, mode: 'x11' }).penAutoNote, false, 'a chosen X11 needs no explanation')
  assert.equal(linuxDisplayHint({ ...base, byStartCommand: true }).startCommandDecides, true, 'a start command with --ozone-platform: the card says it decides')
  assert.equal(linuxDisplayHint(base).startCommandDecides, false)
  console.log('Display mode: decision table, state files, launcher fallback, Hyprland scale and settings hint checks passed.')
})().catch((error) => { console.error(error); process.exit(1) })
