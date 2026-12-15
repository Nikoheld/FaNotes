'use strict'

// Which display system FaNotes uses on Linux: native Wayland or X11 (XWayland on a Wayland desktop).
//
// Chromium picks its Ozone platform in native code before any JavaScript runs, so the choice has to be on the real
// command line. Switches that main.cjs adds later reach only the child processes (GPU, utility) and leave the browser
// process on the other platform: the window then never appears (reproduced under a headless wlroots compositor with
// Electron 43). So the same decision is made in two places that must agree:
//   1. the launcher (AppRun of the AppImage, /usr/bin/fanotes of the Arch package; bash, generated from this file), and
//   2. main.cjs, for a start without a launcher (a bare binary, `electron .`): it relaunches once with the right flags.
// Everything here is a pure function of (environment, command line, small state files), so it is checked without a display.
//
// State files live in the user-data directory (they must be readable by the bash launcher):
//   display-mode    one word: auto | x11 | wayland (the person's choice; a missing file means auto)
//   display-trial   "wayland <pid> <epoch>" while a native Wayland start has not yet shown its first window
//   display-failed  "<electron version or 1> <epoch>" after a native Wayland start failed: X11 is used until the
//                   Electron version changes or the person chooses a mode again

const fs = require('node:fs')
const path = require('node:path')

// Starts that never open a window (the top of main.cjs answers them and exits): a stdio MCP server, the system-search
// command line, the background updater, the install self test. They take no part in the Wayland trial: no trial file, no
// background child (stdin must reach the process), and an exit code of their own is no failed display start.
const WINDOWLESS_SWITCHES = Object.freeze(['--mcp', '--background-update', '--search', '--os-search-service', '--fanotes-self-test'])
const isWindowlessStart = (argv = []) => argv.some((arg) => typeof arg === 'string' && (WINDOWLESS_SWITCHES.includes(arg) || arg.startsWith('--search=')))

const MODES = Object.freeze(['auto', 'x11', 'wayland'])
// One trial file per start (display-trial.<pid of the launcher>): starts at the same time (three .md files opened at once)
// never remove or overwrite each other's trial. Only the instance that holds the single-instance lock confirms or fails it.
const STATE_FILES = Object.freeze({ preference: 'display-mode', trial: 'display-trial', failed: 'display-failed' })
const TRIAL_FILE_REGEX = /^display-trial\.(\d+)$/u
/** A trial whose process is gone for less than this long is a start that just ended, not one that never showed a window. */
const TRIAL_DEAD_GRACE_S = 30
/** The agreed exit code of a native Wayland start that gave up: the launcher that still waits starts X11. */
const WAYLAND_GAVE_UP_EXIT = 75

// The one place that says what `auto` does on a Hyprland laptop with a pen. Chromium 150 speaks tablet-v2 (pressure,
// tilt, eraser, proximity) but a pen on a real Wayland session could not be proven here, so a pen laptop stays on X11
// until somebody confirms it on real hardware; then change this to 'wayland'.
const AUTO_HYPRLAND_WITH_PEN = 'x11'
const AUTO_HYPRLAND_WITHOUT_PEN = 'wayland'

// Device names that mean "this machine has a pen" (/proc/bus/input/devices). Used by JS and by the bash launcher.
const PEN_DEVICE_PATTERN = 'wacom|stylus|\\bpen\\b|digitizer|xp-?pen|huion|gaomon|veikk|ugee|n-?trig|cintiq|intuos|tablet'
// Names that look like a pen by the word "tablet" or "pen" but are none: touchpads and mice, and the "Tablet Mode Switch" a
// convertible reports when its keyboard folds back.
const NOT_A_PEN_PATTERN = 'touchpad|trackpad|keyboard|mouse|consumer control|system control|power button|video bus|speaker|headphone|webcam|camera|tablet[ _-]?mode|mode switch|switch|lid'
const PEN_DEVICE_REGEX = new RegExp(PEN_DEVICE_PATTERN, 'i')
const NOT_A_PEN_REGEX = new RegExp(NOT_A_PEN_PATTERN, 'i')

const normalizeMode = (value) => {
  const mode = String(value ?? '').trim().toLocaleLowerCase('en-US')
  return MODES.includes(mode) ? mode : null
}

const isHyprlandSession = (env = {}) => Boolean(env.HYPRLAND_INSTANCE_SIGNATURE) || /hyprland/iu.test(String(env.XDG_CURRENT_DESKTOP ?? ''))

const hasWaylandSession = (env = {}) => Boolean(env.WAYLAND_DISPLAY)

/** The platform named on the command line (`--ozone-platform=` wins over `--ozone-platform-hint=`), or null. */
function cliPlatform(argv = []) {
  let hint = null
  for (const item of argv) {
    if (typeof item !== 'string') continue
    const match = /^--ozone-platform(-hint)?=(.*)$/u.exec(item)
    if (!match) continue
    const value = match[2].trim().toLocaleLowerCase('en-US')
    if (!match[1]) return value || null
    hint = value || hint
  }
  return hint
}

/** True when any line of /proc/bus/input/devices names a pen or a drawing tablet. */
function penPresentInProc(text) {
  for (const line of String(text ?? '').split('\n')) {
    const match = /^N: Name="(.*)"$/u.exec(line.trim())
    if (match && PEN_DEVICE_REGEX.test(match[1]) && !NOT_A_PEN_REGEX.test(match[1])) return true
  }
  return false
}

function readPenPresent(readFile = fs.readFileSync) {
  try {
    return penPresentInProc(readFile('/proc/bus/input/devices', 'utf8'))
  } catch {
    return false
  }
}

/**
 * The display system for this start.
 * input: { platform, env, argv, preference, penPresent, failed }
 * output: { platform: 'x11' | 'wayland' | 'headless' | null, source, reason }
 *   null means "not Linux: leave everything alone"; 'headless' is the background updater and the self test.
 */
function resolveDisplayMode({ platform = process.platform, env = {}, argv = [], preference = null, penPresent = false, failed = false } = {}) {
  if (platform !== 'linux') return { platform: null, source: 'platform', reason: 'not-linux' }
  if (isWindowlessStart(argv.slice(1)) && cliPlatform(argv) !== 'headless') return { platform: 'x11', source: 'windowless', reason: 'windowless' }
  const explicit = cliPlatform(argv)
  if (explicit === 'headless') return { platform: 'headless', source: 'cli', reason: 'headless' }
  if (explicit === 'x11' || explicit === 'wayland') {
    if (explicit === 'wayland' && !hasWaylandSession(env)) return { platform: 'x11', source: 'session', reason: 'no-wayland-display' }
    return { platform: explicit, source: 'cli', reason: 'command-line' }
  }
  if (!hasWaylandSession(env)) return { platform: 'x11', source: 'session', reason: 'no-wayland-display' }

  const fromEnv = normalizeMode(env.FANOTES_OZONE_PLATFORM)
  const wanted = fromEnv && fromEnv !== 'auto' ? fromEnv : (fromEnv === 'auto' ? 'auto' : (normalizeMode(preference) ?? 'auto'))
  const source = fromEnv && fromEnv !== 'auto' ? 'env' : (wanted !== 'auto' ? 'setting' : 'auto')

  let choice = wanted
  let reason = source === 'auto' ? '' : `chosen-${wanted}`
  if (wanted === 'auto') {
    if (!isHyprlandSession(env)) {
      choice = 'x11'
      reason = 'auto-not-hyprland'
    } else if (penPresent) {
      choice = AUTO_HYPRLAND_WITH_PEN
      reason = 'auto-hyprland-pen'
    } else {
      choice = AUTO_HYPRLAND_WITHOUT_PEN
      reason = 'auto-hyprland'
    }
  }
  // An explicit FANOTES_OZONE_PLATFORM=wayland is the way to try again; a start that fails again falls back by itself.
  if (choice === 'wayland' && failed && source !== 'env') return { platform: 'x11', source: 'fallback', reason: 'wayland-failed-before' }
  return { platform: choice, source, reason }
}

/** The command line and environment that start Electron on `platform` ('x11' | 'wayland'). */
function displayLaunchPlan(platform) {
  const value = platform === 'wayland' ? 'wayland' : 'x11'
  return {
    platform: value,
    env: Object.freeze({ ELECTRON_OZONE_PLATFORM_HINT: value }),
    argv: Object.freeze([`--ozone-platform=${value}`, `--ozone-platform-hint=${value}`]),
  }
}

// ---- state files -------------------------------------------------------------------------------------------------

function readSmallFile(file, readFile = fs.readFileSync) {
  try {
    const info = fs.lstatSync(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 512) return null
    return String(readFile(file, 'utf8')).trim()
  } catch {
    return null
  }
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/** { preference, trials: [{ pid, at, file }], failed: { version, at } | null } from the user-data directory. */
function readDisplayState(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { preference: null, trials: [], failed: null }
  const preference = normalizeMode(readSmallFile(path.join(dir, STATE_FILES.preference)))
  const trials = []
  let names = []
  try { names = fs.readdirSync(dir) } catch { names = [] }
  for (const name of names) {
    const named = TRIAL_FILE_REGEX.exec(name)
    if (!named) continue
    const text = readSmallFile(path.join(dir, name))
    const match = text && /^wayland\s+(\d+)\s+(\d+)$/u.exec(text)
    if (match) trials.push({ pid: Number(match[1]), at: Number(match[2]), file: name })
  }
  const failedText = readSmallFile(path.join(dir, STATE_FILES.failed))
  const failedMatch = failedText && /^(\S+)\s+(\d+)$/u.exec(failedText)
  return {
    preference,
    trials,
    failed: failedMatch ? { version: failedMatch[1], at: Number(failedMatch[2]) } : (failedText ? { version: '1', at: 0 } : null),
  }
}

const TRIAL_MAX_AGE_S = 10 * 60

/**
 * The trials of earlier starts that never confirmed: the process is long gone, or the start hangs for ten minutes. A trial
 * of a start that is still running, or that ended a moment ago, is none (another window opening at the same time).
 */
function trialsLeftBehind(state, now = Date.now() / 1000, alive = processAlive) {
  return (state?.trials ?? []).filter((trial) => (alive(trial.pid) ? now - trial.at > TRIAL_MAX_AGE_S : now - trial.at > TRIAL_DEAD_GRACE_S))
}
const trialLeftBehind = (state, now, alive) => trialsLeftBehind(state, now, alive).length > 0

function removeQuietly(file) {
  try { fs.rmSync(file, { force: true }) } catch { /* a read-only profile just keeps no state */ }
}

function writeQuietly(file, text) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, `${text}\n`, { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

const trialFileName = (pid) => `${STATE_FILES.trial}.${pid}`

/** The trial file this process has to settle: the launcher's (FANOTES_TRIAL_FILE) or its own. null when unusable. */
function ownTrialFile(dir, env = process.env, pid = process.pid) {
  const given = typeof env.FANOTES_TRIAL_FILE === 'string' ? env.FANOTES_TRIAL_FILE : ''
  if (!given) return path.join(dir, trialFileName(pid))
  return path.dirname(given) === dir && TRIAL_FILE_REGEX.test(path.basename(given)) ? given : null
}

function beginTrial(dir, pid = process.pid, now = Date.now()) {
  return writeQuietly(path.join(dir, trialFileName(pid)), `wayland ${pid} ${Math.floor(now / 1000)}`)
}

function confirmTrial(dir, env = process.env, pid = process.pid) {
  const file = ownTrialFile(dir, env, pid)
  if (file) removeQuietly(file)
}

/** The app gives up: the trial file says so, whatever exit code a hung shutdown ends up with (the launcher reads it). */
function markTrialGaveUp(dir, env = process.env, pid = process.pid, now = Date.now()) {
  const file = ownTrialFile(dir, env, pid)
  return Boolean(file) && writeQuietly(file, `gaveup ${pid} ${Math.floor(now / 1000)}`)
}

function markWaylandFailed(dir, version = '1', now = Date.now(), env = process.env, pid = process.pid) {
  const file = ownTrialFile(dir, env, pid)
  if (file) removeQuietly(file)
  return writeQuietly(path.join(dir, STATE_FILES.failed), `${String(version).replace(/\s+/gu, '')} ${Math.floor(now / 1000)}`)
}

/**
 * Called by an X11 (or any) start: a failure marker written by the launcher has no Electron version yet, and one from an
 * older Electron is dropped so that a newer Chromium gets another chance. Returns what happened for the log.
 */
function reconcileFailure(dir, version) {
  const file = path.join(dir, STATE_FILES.failed)
  const state = readDisplayState(dir)
  if (!state.failed) return 'none'
  if (state.failed.version === '1') {
    writeQuietly(file, `${String(version).replace(/\s+/gu, '')} ${state.failed.at || Math.floor(Date.now() / 1000)}`)
    return 'stamped'
  }
  if (state.failed.version !== String(version)) {
    removeQuietly(file)
    return 'cleared'
  }
  return 'kept'
}

/** Removes the trial files `trialsLeftBehind` found (they are counted as one failure, once). */
function clearLeftBehindTrials(dir, state, now = Date.now() / 1000, alive = processAlive) {
  for (const trial of trialsLeftBehind(state, now, alive)) removeQuietly(path.join(dir, trial.file))
}

function setDisplayPreference(dir, mode) {
  const value = normalizeMode(mode)
  if (!value) return false
  // Choosing a mode on purpose is a new try: a remembered failure no longer holds.
  removeQuietly(path.join(dir, STATE_FILES.failed))
  return writeQuietly(path.join(dir, STATE_FILES.preference), value)
}

/** Everything a start needs from disk and /proc, then the decision. */
function decideDisplayMode({ env = process.env, argv = process.argv, dir = null, platform = process.platform, readFile = fs.readFileSync, alive = processAlive } = {}) {
  const state = dir ? readDisplayState(dir) : { preference: null, trials: [], failed: null }
  const trialFailed = trialLeftBehind(state, Date.now() / 1000, alive)
  const failed = Boolean(state.failed) || trialFailed
  const penPresent = platform === 'linux' ? readPenPresent(readFile) : false
  const decision = resolveDisplayMode({ platform, env, argv, preference: state.preference, penPresent, failed })
  return { ...decision, state, trialFailed, penPresent }
}

// ---- the bash launcher -------------------------------------------------------------------------------------------

/**
 * Bash that makes the same decision as resolveDisplayMode, runs the binary, and falls back to X11 by itself when a
 * native Wayland start dies before its first window. `binary` is a bash expression for the Electron binary.
 * It never blocks a start: every failure of the helpers leaves X11, the mode used before native Wayland existed.
 */
function launcherScript(binary) {
  return `# --- FaNotes display mode: generated from electron/display-mode.cjs, do not edit by hand ---
fanotes_state_dir="\${FANOTES_CONFIG_DIR:-\${XDG_CONFIG_HOME:-\${HOME:-/nonexistent}/.config}/FaNotes}"
fanotes_hyprland() { [[ -n "\${HYPRLAND_INSTANCE_SIGNATURE:-}" || "\${XDG_CURRENT_DESKTOP:-}" == *[Hh]yprland* ]]; }
fanotes_pen_present() { grep -i '^N: Name=' "\${FANOTES_PROC_ROOT:-/proc}/bus/input/devices" 2>/dev/null | grep -iE '${PEN_DEVICE_PATTERN}' | grep -ivE '${NOT_A_PEN_PATTERN}' | grep -q .; }
fanotes_state_word() { local f="$fanotes_state_dir/$1"; [[ -f "$f" && ! -L "$f" ]] && head -c 64 "$f" 2>/dev/null | head -n 1 | tr -d '\\r'; }
fanotes_pick_display() {
  local arg want="" setting trial pid at now from_env=0 windowless=0
  for arg in "$@"; do
    case "$arg" in
      ${WINDOWLESS_SWITCHES.join('|')}|--search=*) windowless=1 ;;
      --ozone-platform=headless|--ozone-platform-hint=headless) echo headless; return ;;
      --ozone-platform=x11|--ozone-platform=wayland) echo cli; return ;;
    esac
  done
  # No window, no trial: exactly the start from before native Wayland existed.
  if [[ "$windowless" == 1 ]]; then echo x11; return; fi
  if [[ -z "\${WAYLAND_DISPLAY:-}" ]]; then echo x11; return; fi
  want="\${FANOTES_OZONE_PLATFORM:-}"
  [[ "$want" == wayland ]] && from_env=1
  if [[ "$want" != x11 && "$want" != wayland && "$want" != auto ]]; then
    setting="$(fanotes_state_word display-mode)"
    want="auto"
    [[ "$setting" == x11 || "$setting" == wayland ]] && want="$setting"
  fi
  if [[ "$want" == auto ]]; then
    if fanotes_hyprland; then
      if fanotes_pen_present; then want=${AUTO_HYPRLAND_WITH_PEN}; else want=${AUTO_HYPRLAND_WITHOUT_PEN}; fi
    else want=x11; fi
  fi
  if [[ "$want" == wayland ]]; then
    if [[ "$from_env" != 1 && -n "$(fanotes_state_word display-failed)" ]]; then want=x11
    else
      # One trial file per launcher: a start that runs right now, or that ended a moment ago, is another window opening.
      now="$(date +%s)"
      for f in "$fanotes_state_dir"/display-trial.*; do
        [[ -f "$f" && ! -L "$f" ]] || continue
        trial="$(head -c 64 "$f" 2>/dev/null | head -n 1 | tr -d '\\r')"
        read -r _ pid at <<<"$trial"
        [[ "$pid" =~ ^[0-9]+$ && "$at" =~ ^[0-9]+$ ]] || { rm -f "$f" 2>/dev/null; continue; }
        if kill -0 "$pid" 2>/dev/null; then
          (( now - at > ${TRIAL_MAX_AGE_S} )) || continue
        else
          (( now - at > ${TRIAL_DEAD_GRACE_S} )) || continue
        fi
        rm -f "$f" 2>/dev/null
        mkdir -p "$fanotes_state_dir" 2>/dev/null && echo "1 $now" > "$fanotes_state_dir/display-failed" 2>/dev/null
        want=x11
      done
    fi
  fi
  echo "$want"
}
fanotes_display="$(fanotes_pick_display "$@" 2>/dev/null || echo x11)"
fanotes_trial_file="$fanotes_state_dir/display-trial.$$"
case "$fanotes_display" in
  headless|cli) exec ${binary} \${extra_args[@]+"\${extra_args[@]}"} "$@" ;;
  wayland)
    if mkdir -p "$fanotes_state_dir" 2>/dev/null && echo "wayland $$ $(date +%s)" > "$fanotes_trial_file" 2>/dev/null; then
      fanotes_rc=0
      export ELECTRON_OZONE_PLATFORM_HINT=wayland FANOTES_DISPLAY_APPLIED=1 FANOTES_TRIAL_FILE="$fanotes_trial_file"
      ${binary} --ozone-platform=wayland --ozone-platform-hint=wayland \${extra_args[@]+"\${extra_args[@]}"} "$@" <&0 &
      fanotes_child=$!
      trap 'kill -TERM "$fanotes_child" 2>/dev/null' TERM INT HUP
      while true; do
        wait "$fanotes_child" && fanotes_rc=0 || fanotes_rc=$?
        kill -0 "$fanotes_child" 2>/dev/null || break
      done
      trap - TERM INT HUP
      if [[ -f "$fanotes_trial_file" ]]; then
        # The window never showed. A crash or abort means native Wayland does not work here: remember it and start again on X11.
        fanotes_gaveup=0
        grep -q '^gaveup' "$fanotes_trial_file" 2>/dev/null && fanotes_gaveup=1
        rm -f "$fanotes_trial_file"
        if [[ "$fanotes_gaveup" == 1 ]] || (( (fanotes_rc >= 1 && fanotes_rc <= 127) || fanotes_rc == 133 || fanotes_rc == 134 || fanotes_rc == 139 )); then
          echo "1 $(date +%s)" > "$fanotes_state_dir/display-failed" 2>/dev/null || true
          echo "FaNotes: the native Wayland start failed (exit $fanotes_rc); starting on X11. Set FANOTES_OZONE_PLATFORM=wayland to try again." >&2
          export ELECTRON_OZONE_PLATFORM_HINT=x11 FANOTES_DISPLAY_APPLIED=1
          unset FANOTES_TRIAL_FILE
          exec ${binary} --ozone-platform=x11 --ozone-platform-hint=x11 \${extra_args[@]+"\${extra_args[@]}"} "$@"
        fi
      fi
      exit "$fanotes_rc"
    fi
    export ELECTRON_OZONE_PLATFORM_HINT=wayland FANOTES_DISPLAY_APPLIED=1
    exec ${binary} --ozone-platform=wayland --ozone-platform-hint=wayland \${extra_args[@]+"\${extra_args[@]}"} "$@" ;;
  *)
    export ELECTRON_OZONE_PLATFORM_HINT=x11 FANOTES_DISPLAY_APPLIED=1
    exec ${binary} --ozone-platform=x11 --ozone-platform-hint=x11 \${extra_args[@]+"\${extra_args[@]}"} "$@" ;;
esac
# --- end of the display mode launcher ---`
}

module.exports = {
  AUTO_HYPRLAND_WITHOUT_PEN,
  AUTO_HYPRLAND_WITH_PEN,
  MODES,
  NOT_A_PEN_PATTERN,
  PEN_DEVICE_PATTERN,
  STATE_FILES,
  TRIAL_MAX_AGE_S,
  TRIAL_FILE_REGEX,
  beginTrial,
  cliPlatform,
  confirmTrial,
  decideDisplayMode,
  displayLaunchPlan,
  hasWaylandSession,
  isHyprlandSession,
  isWindowlessStart,
  WINDOWLESS_SWITCHES,
  launcherScript,
  markTrialGaveUp,
  markWaylandFailed,
  normalizeMode,
  penPresentInProc,
  readDisplayState,
  reconcileFailure,
  resolveDisplayMode,
  setDisplayPreference,
  trialLeftBehind,
  trialsLeftBehind,
  clearLeftBehindTrials,
  ownTrialFile,
  TRIAL_DEAD_GRACE_S,
  WAYLAND_GAVE_UP_EXIT,
}
