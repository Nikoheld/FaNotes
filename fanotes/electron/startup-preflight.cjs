'use strict'

const childProcess = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const displayMode = require('./display-mode.cjs')

const SINGLETON_NAMES = Object.freeze(['SingletonCookie', 'SingletonSocket', 'SingletonLock'])
const VULKAN_FEATURES = Object.freeze(['Vulkan', 'DefaultANGLEVulkan', 'VulkanFromANGLE'])
const UNUSED_CHROMIUM_FEATURES = Object.freeze([
  'AutofillServerCommunication',
  'CertificateTransparencyComponentUpdater',
  'GlobalMediaControls',
  'InterestFeedContentSuggestions',
  'MediaRouter',
  'OptimizationHints',
  'Translate',
])
const DESKTOP_GPU_FEATURES = Object.freeze([
  'CanvasOopRasterization',
])
const ALLOWED_MEMORY_BUDGETS_MB = Object.freeze([1536, 2048, 3072, 4096, 6144, 8192])

function commaSeparated(value) {
  return String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean)
}

function mergeSwitchValues(commandLine, name, additions) {
  const values = new Set(commaSeparated(commandLine.getSwitchValue(name)))
  additions.forEach((value) => values.add(value))
  commandLine.appendSwitch(name, [...values].join(','))
}

function removeSwitchValues(commandLine, name, removals) {
  const blocked = new Set(removals.map((value) => value.toLocaleLowerCase('en-US')))
  const values = commaSeparated(commandLine.getSwitchValue(name))
    .filter((value) => !blocked.has(value.toLocaleLowerCase('en-US')))
  commandLine.removeSwitch?.(name)
  if (values.length) commandLine.appendSwitch(name, values.join(','))
}

// Hyprland reads every one of these as a boolean (config values are not only `true`/`false`).
const HYPRLAND_TRUE_WORDS = new Set(['true', 'yes', 'on', '1'])
const HYPRLAND_MAX_FILES = 24
const HYPRLAND_MAX_BYTES = 256 * 1024

function stripHyprlandComment(line) {
  const hash = String(line).indexOf('#')
  return hash === -1 ? String(line) : String(line).slice(0, hash)
}

function expandHyprlandPath(raw, environment, fromDir) {
  let value = String(raw ?? '').trim().replace(/^['"]|['"]$/gu, '')
  if (!value) return ''
  const home = typeof environment.HOME === 'string' ? environment.HOME : ''
  const xdg = typeof environment.XDG_CONFIG_HOME === 'string' && environment.XDG_CONFIG_HOME
    ? environment.XDG_CONFIG_HOME
    : (home ? path.join(home, '.config') : '')
  if (value === '~') {
    value = home
  } else if (value.startsWith('~/')) {
    value = home ? path.join(home, value.slice(2)) : ''
  }
  value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu, (_match, braced, bare) => {
    const name = braced || bare
    if (name === 'HOME') return home
    if (name === 'XDG_CONFIG_HOME') return xdg
    const found = environment[name]
    return typeof found === 'string' ? found : ''
  })
  if (!value) return ''
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(fromDir, value)
}

function resolveHyprlandSourceTargets(pattern, environment, fromDir) {
  const expanded = expandHyprlandPath(pattern, environment, fromDir)
  if (!expanded) return []
  if (!/[*?\[]/u.test(expanded)) return [expanded]
  try {
    return fs.globSync(expanded).filter(Boolean).sort()
  } catch {
    return []
  }
}

function scanHyprlandForceZeroScaling(filePath, environment, readFile, visited) {
  const resolved = path.resolve(filePath)
  if (visited.has(resolved) || visited.size >= HYPRLAND_MAX_FILES) return null
  visited.add(resolved)
  let text
  try {
    const info = fs.statSync(resolved)
    if (!info.isFile() || info.size <= 0 || info.size > HYPRLAND_MAX_BYTES) return null
    text = readFile(resolved, 'utf8')
  } catch {
    return null
  }
  let last = null
  const fromDir = path.dirname(resolved)
  for (const rawLine of String(text).split(/\r?\n/u)) {
    const line = stripHyprlandComment(rawLine).trim()
    if (!line) continue
    const source = /^source\s*=\s*(.+)$/iu.exec(line)
    if (source) {
      for (const target of resolveHyprlandSourceTargets(source[1], environment, fromDir)) {
        const nested = scanHyprlandForceZeroScaling(target, environment, readFile, visited)
        if (nested !== null) last = nested
      }
      continue
    }
    const scaling = /^force_zero_scaling\s*=\s*(true|yes|on|1|false|no|off|0)\b/iu.exec(line)
    if (scaling) last = HYPRLAND_TRUE_WORDS.has(scaling[1].toLocaleLowerCase('en-US'))
  }
  return last
}

function readHyprlandForceZeroScaling(environment = process.env, readFile = fs.readFileSync) {
  const configured = typeof environment.FANOTES_HYPRLAND_CONFIG === 'string'
    ? environment.FANOTES_HYPRLAND_CONFIG.trim()
    : ''
  const home = typeof environment.HOME === 'string' ? environment.HOME : ''
  // Hyprland itself looks in $XDG_CONFIG_HOME/hypr first and falls back to ~/.config.
  const xdg = typeof environment.XDG_CONFIG_HOME === 'string' && path.isAbsolute(environment.XDG_CONFIG_HOME) ? environment.XDG_CONFIG_HOME : ''
  const configRoot = xdg || (home ? path.join(home, '.config') : '')
  // Hyprland 0.55+ prefers hyprland.lua over hyprland.conf when both exist.
  const roots = configured
    ? [configured]
    : (configRoot ? [path.join(configRoot, 'hypr', 'hyprland.lua'), path.join(configRoot, 'hypr', 'hyprland.conf')] : [])
  for (const file of roots) {
    if (/\.lua$/iu.test(file)) {
      const lua = scanLuaForceZeroScaling(file, readFile, new Set())
      if (lua !== null) return lua
      // An existing hyprland.lua is the config; a leftover hyprland.conf next to it is not read.
      try { if (fs.statSync(file).isFile()) return false } catch { /* no Lua config: the .conf follows */ }
      continue
    }
    if (scanHyprlandForceZeroScaling(file, environment, readFile, new Set())) return true
  }
  return false
}

/**
 * Scans a Hyprland Lua config (hyprland.lua, Hyprland 0.55+) for `force_zero_scaling = <bool>`. Lua is never run: the text
 * is only searched, `--` comments are dropped, and local modules named in `require("name")` are followed (same folder).
 */
function scanLuaForceZeroScaling(filePath, readFile, visited, depth = 0) {
  const resolved = path.resolve(filePath)
  if (visited.has(resolved) || visited.size >= HYPRLAND_MAX_FILES || depth > 4) return null
  visited.add(resolved)
  let text
  try {
    const info = fs.statSync(resolved)
    if (!info.isFile() || info.size <= 0 || info.size > HYPRLAND_MAX_BYTES) return null
    text = String(readFile(resolved, 'utf8'))
  } catch {
    return null
  }
  const stripped = text.replace(/--\[(=*)\[[\s\S]*?\]\1\]/gu, '').replace(/--[^\n]*/gu, '')
  let last = null
  const fromDir = path.dirname(resolved)
  const pattern = /force_zero_scaling\s*=\s*(true|false)\b|\brequire\s*\(?\s*["']([\w.\-/]+)["']/gu
  for (const match of stripped.matchAll(pattern)) {
    if (match[1]) {
      last = match[1] === 'true'
      continue
    }
    const name = match[2].replace(/\./gu, '/')
    for (const candidate of [`${name}.lua`, path.join(name, 'init.lua')]) {
      const target = path.resolve(fromDir, candidate)
      if (!target.startsWith(`${fromDir}${path.sep}`) && target !== fromDir) continue
      const nested = scanLuaForceZeroScaling(target, readFile, visited, depth + 1)
      if (nested !== null) { last = nested; break }
    }
  }
  return last
}

/** `hyprctl -j getoption xwayland:force_zero_scaling` -> true / false / null. Hyprland prints the value as int, bool or text. */
function parseHyprlandBoolOption(output) {
  let value
  try {
    value = JSON.parse(String(output ?? ''))
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (typeof value.int === 'number' && Number.isFinite(value.int)) return value.int !== 0
  if (typeof value.bool === 'boolean') return value.bool
  if (typeof value.custom === 'string') return HYPRLAND_TRUE_WORDS.has(value.custom.trim().toLocaleLowerCase('en-US'))
  return null
}

function runHyprctlGetoption(environment, option) {
  return childProcess.execFileSync('hyprctl', ['-j', 'getoption', option], {
    encoding: 'utf8',
    timeout: HYPRCTL_TIMEOUT_MS,
    env: environment,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  })
}

function runHyprctlGetoptionAsync(environment, option) {
  return new Promise((resolve, reject) => {
    childProcess.execFile('hyprctl', ['-j', 'getoption', option], {
      encoding: 'utf8',
      timeout: HYPRCTL_TIMEOUT_MS,
      env: environment,
      windowsHide: true,
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  })
}

/**
 * Asks the running Hyprland. This is the only answer that is right for every config format (hyprland.lua, hyprland.conf,
 * includes, `hyprctl keyword` at run time); null when there is no Hyprland session or hyprctl does not answer.
 */
function readHyprlandZeroScalingLive(environment = process.env, run = runHyprctlGetoption) {
  if (!environment.HYPRLAND_INSTANCE_SIGNATURE) return null
  try {
    return parseHyprlandBoolOption(run(environment, 'xwayland:force_zero_scaling'))
  } catch {
    return null
  }
}

function linuxWindowFrameOptions() {
  return Object.freeze({
    frame: true,
    titleBarStyle: 'default',
    autoHideMenuBar: true,
  })
}

function linuxOzoneLaunchPlan(platform = 'x11') {
  return displayMode.displayLaunchPlan(platform)
}

/** The Exec line of the desktop entry: the launcher decides X11 or Wayland, so no Ozone flags here. */
function linuxOzoneDesktopExec(binary = 'fanotes') {
  return binary
}

/** The display-mode part of the launcher (bash): decision, native Wayland trial and the fall back to X11. */
function linuxOzoneAppRunExecLine(binaryExpression) {
  return displayMode.launcherScript(binaryExpression)
}

/**
 * AppRun shell that runs before the Electron binary starts (bash). It never blocks a start and changes no default:
 *  - Ubuntu 23.10+/24.04 restrict unprivileged user namespaces through AppArmor, and an AppImage cannot ship a setuid
 *    chrome-sandbox, so Chromium may abort with "No usable sandbox". When that restriction is detected, the reason and
 *    the one-line fix go to stderr (and a desktop notification when notify-send exists) before the normal start.
 *    FANOTES_ALLOW_NO_SANDBOX=1 is an explicit, user-chosen opt-in to --no-sandbox; it is never set by FaNotes itself.
 * The X11 / native Wayland choice follows in linuxOzoneAppRunExecLine (electron/display-mode.cjs).
 */
function linuxAppRunPreamble(binaryExpression) {
  const script = `fanotes_userns_restricted() {
  local proc restricted max clone
  proc="\${FANOTES_PROC_ROOT:-/proc}"
  restricted="$(cat "$proc/sys/kernel/apparmor_restrict_unprivileged_userns" 2>/dev/null || echo 0)"
  max="$(cat "$proc/sys/user/max_user_namespaces" 2>/dev/null || echo 1)"
  clone="$(cat "$proc/sys/kernel/unprivileged_userns_clone" 2>/dev/null || echo 1)"
  [[ "$restricted" == 1 || "$max" == 0 || "$clone" == 0 ]]
}
extra_args=()
if fanotes_userns_restricted; then
  if [[ "\${FANOTES_ALLOW_NO_SANDBOX:-}" == 1 ]]; then
    echo "FaNotes: starting WITHOUT the Chromium sandbox because FANOTES_ALLOW_NO_SANDBOX=1 is set." >&2
    extra_args+=(--no-sandbox)
  else
    note="FaNotes: this system restricts unprivileged user namespaces (AppArmor), so the Chromium sandbox may not start. Fix: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 (or allow FaNotes in an AppArmor profile), or set FANOTES_ALLOW_NO_SANDBOX=1 to start without the sandbox at your own risk."
    echo "$note" >&2
    if command -v notify-send >/dev/null 2>&1; then notify-send "FaNotes" "$note" >/dev/null 2>&1 || true; fi
  fi
fi`
  return script
}

/**
 * Launcher part for starts that need no Electron app (bash), before everything else:
 *  - ELECTRON_RUN_AS_NODE=1 (an AI program or the system search starts a script): the binary is plain Node then and
 *    refuses every Chromium switch ("bad option: --ozone-platform=x11"), so the arguments pass unchanged.
 *  - --mcp: the MCP server is a Node script. As plain Node it is one process and needs no display; the
 *    whole app would be seven processes for every AI program that connects.
 */
function linuxNodeStart(binaryExpression) {
  return `if [[ -n "\${ELECTRON_RUN_AS_NODE:-}" ]]; then exec ${binaryExpression} "$@"; fi
for arg in "$@"; do
  [[ "$arg" == --mcp ]] || continue
  fanotes_asar="$(dirname ${binaryExpression})/resources/app.asar"
  if [[ -f "$fanotes_asar" ]]; then ELECTRON_RUN_AS_NODE=1 exec ${binaryExpression} "$fanotes_asar/electron/fanotes-mcp.cjs" "$@"; fi
  break
done`
}

/** The whole /usr/bin/fanotes of the Arch package (packaging/fanotes-launcher.sh is this text). */
function linuxPackageLauncher(binaryExpression) {
  return `#!/bin/bash
set -euo pipefail
${linuxNodeStart(binaryExpression)}
extra_args=()
${linuxOzoneAppRunExecLine(binaryExpression)}
`
}

/**
 * The display system this process runs on, from its own command line and environment: the launcher's flags, else the
 * hint, else what Chromium's automatic choice does (Wayland whenever a Wayland display is set).
 */
function effectiveDisplayPlatform(environment = process.env, argv = process.argv) {
  const cli = displayMode.cliPlatform(argv)
  if (cli === 'x11' || cli === 'wayland' || cli === 'headless') return cli
  const hint = String(environment.ELECTRON_OZONE_PLATFORM_HINT ?? '').toLocaleLowerCase('en-US')
  if (environment.FANOTES_DISPLAY_APPLIED === '1' && (hint === 'x11' || hint === 'wayland')) return hint
  return environment.WAYLAND_DISPLAY ? 'wayland' : 'x11'
}

/** Command line for a restart on `platform`: the old Ozone flags are replaced, everything else is kept. */
function relaunchArgsFor(platform, argv = process.argv) {
  const kept = argv.slice(1).filter((item) => !(typeof item === 'string' && /^--ozone-platform(-hint)?=/u.test(item)))
  return [...kept, ...displayMode.displayLaunchPlan(platform).argv]
}

/**
 * Decides X11 or native Wayland for this start (electron/display-mode.cjs) and, when the process was started without
 * the launcher on the other one, says that it must restart once with the right flags (Chromium cannot switch in place).
 * Never throws; `dir` is the user-data directory that holds the display-* state files.
 */
function configureLinuxDisplay(electronApp, environment = process.env, argv = process.argv, options = {}) {
  if (process.platform !== 'linux') return { platform: null, effective: null, relaunch: false, relaunchArgs: [], reason: 'not-linux' }
  let dir = options.dir ?? null
  if (!dir) {
    try { dir = electronApp.getPath('userData') } catch { dir = null }
  }
  let decision
  try {
    decision = displayMode.decideDisplayMode({ env: environment, argv, dir, platform: 'linux', readFile: options.readFile, alive: options.alive })
  } catch {
    decision = { platform: 'x11', source: 'error', reason: 'decision-failed', state: { preference: null, trials: [], failed: null }, trialFailed: false, penPresent: false }
  }
  const effective = effectiveDisplayPlatform(environment, argv)
  const applied = environment.FANOTES_DISPLAY_APPLIED === '1'
  const wanted = decision.platform === 'x11' || decision.platform === 'wayland' ? decision.platform : null
  const relaunch = Boolean(wanted && !applied && effective !== wanted && effective !== 'headless')
  // The launcher has already counted a left-behind trial as a failure; a start without it does so here.
  if (dir && decision.trialFailed) {
    displayMode.clearLeftBehindTrials(dir, decision.state)
    if (!decision.state.failed) displayMode.markWaylandFailed(dir, process.versions.electron, Date.now(), {}, process.pid)
  }
  return {
    platform: wanted ?? decision.platform,
    effective,
    relaunch,
    relaunchArgs: relaunch && wanted ? relaunchArgsFor(wanted, argv) : [],
    reason: decision.reason,
    source: decision.source,
    penPresent: decision.penPresent,
    dir,
    state: decision.state,
  }
}

const DEVICE_SCALE_MIN = 0.5
const DEVICE_SCALE_MAX = 4
const DEVICE_SCALE_FALLBACK = 2
const HYPRCTL_TIMEOUT_MS = 1500

function normalizeDeviceScale(value) {
  const scale = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  if (!Number.isFinite(scale) || scale < DEVICE_SCALE_MIN || scale > DEVICE_SCALE_MAX) return null
  return Math.round(scale * 1000) / 1000
}

/** Scale of the focused Hyprland monitor from `hyprctl -j monitors` output. */
function hyprlandFocusedMonitorScale(output) {
  let monitors
  try {
    monitors = JSON.parse(String(output ?? ''))
  } catch {
    return null
  }
  if (!Array.isArray(monitors)) return null
  const focused = monitors.find((monitor) => monitor && monitor.focused === true)
  const candidates = focused ? [focused, ...monitors] : monitors
  for (const monitor of candidates) {
    const scale = normalizeDeviceScale(monitor?.scale)
    if (scale) return scale
  }
  return null
}

function runHyprctlMonitors(environment) {
  return childProcess.execFileSync('hyprctl', ['-j', 'monitors'], {
    encoding: 'utf8',
    timeout: HYPRCTL_TIMEOUT_MS,
    env: environment,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  })
}

function runHyprctlMonitorsAsync(environment) {
  return new Promise((resolve, reject) => {
    childProcess.execFile('hyprctl', ['-j', 'monitors'], {
      encoding: 'utf8',
      timeout: HYPRCTL_TIMEOUT_MS,
      env: environment,
      windowsHide: true,
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  })
}

const HYPRLAND_SCALE_CACHE_NAME = 'hyprland-scale.json'

/** Where the last Hyprland monitor scale is remembered, or null when the app has no user-data path. */
function hyprlandScaleCachePath(electronApp) {
  try {
    const userData = typeof electronApp?.getPath === 'function' ? electronApp.getPath('userData') : null
    return typeof userData === 'string' && path.isAbsolute(userData) ? path.join(userData, HYPRLAND_SCALE_CACHE_NAME) : null
  } catch {
    return null
  }
}

/** The scale stored by the last launch (a plain tiny file; anything odd counts as no cache). */
function readCachedHyprlandScale(cacheFile) {
  if (typeof cacheFile !== 'string' || !cacheFile) return null
  try {
    const info = fs.lstatSync(cacheFile)
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 4096) return null
    return normalizeDeviceScale(JSON.parse(fs.readFileSync(cacheFile, 'utf8'))?.scale)
  } catch {
    return null
  }
}

function readCachedZeroScaling(cacheFile) {
  if (typeof cacheFile !== 'string' || !cacheFile) return null
  try {
    const info = fs.lstatSync(cacheFile)
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 4096) return null
    const value = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))?.zeroScaling
    return typeof value === 'boolean' ? value : null
  } catch {
    return null
  }
}

/** Stores what is known (scale and/or force_zero_scaling) next to what is already cached. */
function writeCachedHyprland(cacheFile, patch) {
  if (typeof cacheFile !== 'string' || !cacheFile) return Promise.resolve(false)
  let current = {}
  try {
    const info = fs.lstatSync(cacheFile)
    if (info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= 4096) current = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) ?? {}
  } catch { /* no cache yet */ }
  const next = { scale: normalizeDeviceScale(current.scale) ?? undefined, zeroScaling: typeof current.zeroScaling === 'boolean' ? current.zeroScaling : undefined }
  if (patch.scale !== undefined) { const scale = normalizeDeviceScale(patch.scale); if (scale) next.scale = scale }
  if (typeof patch.zeroScaling === 'boolean') next.zeroScaling = patch.zeroScaling
  if (next.scale === undefined && next.zeroScaling === undefined) return Promise.resolve(false)
  return fs.promises.writeFile(cacheFile, `${JSON.stringify(next)}\n`, { mode: 0o600 }).then(() => true, () => false)
}

function writeCachedHyprlandScale(cacheFile, scale) {
  if (!normalizeDeviceScale(scale)) return Promise.resolve(false)
  return writeCachedHyprland(cacheFile, { scale })
}

function readHyprlandMonitorScale(environment = process.env, run = runHyprctlMonitors) {
  if (!environment.HYPRLAND_INSTANCE_SIGNATURE) return null
  try {
    return hyprlandFocusedMonitorScale(run(environment))
  } catch {
    return null
  }
}

/**
 * Device scale for an XWayland window that the compositor leaves unscaled
 * (`force_zero_scaling`). The focused monitor's real scale is the truth — a
 * fixed 2 rendered a 1.25/1.5/1.6 desktop too large. FANOTES_DEVICE_SCALE
 * overrides; the scale cached by the previous launch is used next, so startup does
 * not wait on hyprctl (`refreshHyprlandMonitorScale` re-checks it after `ready`);
 * GDK_SCALE (× GDK_DPI_SCALE, the Hyprland wiki recipe) is the fallback when
 * hyprctl is unavailable.
 */
function resolveLinuxDeviceScale(environment = process.env, run = runHyprctlMonitors, cachedScale = null) {
  const explicit = normalizeDeviceScale(environment.FANOTES_DEVICE_SCALE)
  if (explicit) return { scale: explicit, source: 'FANOTES_DEVICE_SCALE' }
  // The last launch's monitor scale: no blocking hyprctl call before the app is ready.
  const cached = normalizeDeviceScale(cachedScale)
  if (cached) return { scale: cached, source: 'cache' }
  const monitor = readHyprlandMonitorScale(environment, run)
  if (monitor) return { scale: monitor, source: 'hyprctl' }
  const gdkScale = Number.parseFloat(String(environment.GDK_SCALE ?? ''))
  if (Number.isFinite(gdkScale) && gdkScale > 0) {
    const dpiScale = Number.parseFloat(String(environment.GDK_DPI_SCALE ?? ''))
    const gdk = normalizeDeviceScale(gdkScale * (Number.isFinite(dpiScale) && dpiScale > 0 ? dpiScale : 1))
    if (gdk) return { scale: gdk, source: 'GDK_SCALE' }
  }
  return { scale: DEVICE_SCALE_FALLBACK, source: 'fallback' }
}

function configureLinuxInputPlatform(electronApp, environment = process.env, run = runHyprctlMonitors, options = {}) {
  if (process.platform !== 'linux') {
    return { ozone: null, scaleFactor: null, scaleSource: null, monitorScale: null, hyprlandZeroScaling: false }
  }
  const commandLine = electronApp.commandLine
  // Native Wayland: Chromium scales through wp-fractional-scale and wp-viewporter by itself. No device scale switch,
  // no force_zero_scaling, no hyprctl: nothing to ask and nothing to blur.
  if (options.displayPlatform === 'wayland') {
    return { ozone: 'wayland', scaleFactor: null, scaleSource: null, monitorScale: null, hyprlandZeroScaling: false, cacheFile: null }
  }
  commandLine.appendSwitch('ozone-platform', 'x11')
  commandLine.appendSwitch('ozone-platform-hint', 'x11')
  const cacheFile = options.cacheFile ?? hyprlandScaleCachePath(electronApp)
  // force_zero_scaling: the config text (hyprland.conf and hyprland.lua) says yes quickly; otherwise the value cached by
  // the last launch; on the very first launch the running Hyprland is asked once (hyprctl getoption), which also covers
  // Lua modules and `hyprctl keyword`. refreshHyprlandMonitorScale re-checks it after `ready`.
  const cachedZero = readCachedZeroScaling(cacheFile)
  let hyprlandZeroScaling = readHyprlandForceZeroScaling(environment)
  if (!hyprlandZeroScaling) {
    if (cachedZero !== null) hyprlandZeroScaling = cachedZero
    else hyprlandZeroScaling = readHyprlandZeroScalingLive(environment, options.runOption) === true
  }
  // With a cache path the monitor scale is not asked at startup when a cached value exists: the
  // monitor query moves to `refreshHyprlandMonitorScale`, after `ready`.
  const cachedScale = readCachedHyprlandScale(cacheFile)
  const deferHyprctl = Boolean(cachedScale)
  let scaleFactor = null
  let scaleSource = null
  let monitorScale = null
  if (hyprlandZeroScaling) {
    const existing = normalizeDeviceScale(commandLine.getSwitchValue('force-device-scale-factor'))
    if (existing) {
      scaleFactor = existing
      scaleSource = 'command-line'
    } else {
      const resolved = resolveLinuxDeviceScale(environment, run, cachedScale)
      scaleFactor = resolved.scale
      scaleSource = resolved.source
      commandLine.appendSwitch('force-device-scale-factor', String(scaleFactor))
    }
    if (scaleSource === 'hyprctl') monitorScale = scaleFactor
    else if (!deferHyprctl) monitorScale = readHyprlandMonitorScale(environment, run)
  } else if (!deferHyprctl) {
    // Compositor-scaled XWayland: Chromium must stay at 1, but a HiDPI monitor
    // then shows an upscaled (blurry) window — worth a hint in the log.
    monitorScale = readHyprlandMonitorScale(environment, run)
  }
  // First launch (no cached scale) still asks hyprctl here, once: the switch cannot change later.
  if (scaleSource === 'hyprctl' && cacheFile) {
    try { fs.writeFileSync(cacheFile, `${JSON.stringify({ scale: scaleFactor, zeroScaling: hyprlandZeroScaling })}\n`, { mode: 0o600 }) } catch { /* best effort */ }
  }
  return {
    ozone: 'x11',
    scaleFactor,
    scaleSource,
    monitorScale,
    hyprlandZeroScaling,
    cacheFile,
  }
}

/**
 * Async monitor query for after `ready` (never blocks the main process): returns the focused
 * monitor's scale (or null), refreshes the cache, and flags a cached scale that no longer matches.
 * The device scale switch cannot change at runtime, so a stale value applies from the next launch.
 */
async function refreshHyprlandMonitorScale(startup, environment = process.env, run = runHyprctlMonitorsAsync, runOption = runHyprctlGetoptionAsync) {
  if (!environment.HYPRLAND_INSTANCE_SIGNATURE) return { monitorScale: null, stale: false }
  let monitorScale = null
  try {
    monitorScale = hyprlandFocusedMonitorScale(await run(environment))
  } catch {
    return { monitorScale: null, stale: false }
  }
  if (!monitorScale) return { monitorScale: null, stale: false }
  if (startup?.cacheFile && readCachedHyprlandScale(startup.cacheFile) !== monitorScale) {
    await writeCachedHyprlandScale(startup.cacheFile, monitorScale)
  }
  const stale = Boolean(startup?.hyprlandZeroScaling && startup.scaleSource === 'cache' && startup.scaleFactor !== monitorScale)
  const result = { monitorScale, stale }
  // force_zero_scaling toggled since the cache was written: the next start is right, this one is not.
  try {
    const live = parseHyprlandBoolOption(await runOption(environment, 'xwayland:force_zero_scaling'))
    if (live !== null && startup?.cacheFile) {
      if (readCachedZeroScaling(startup.cacheFile) !== live) await writeCachedHyprland(startup.cacheFile, { zeroScaling: live })
      if (live !== Boolean(startup.hyprlandZeroScaling)) result.zeroScalingChanged = live
    }
  } catch { /* an old hyprctl without getoption: the config text decides */ }
  return result
}

function configureLinuxGraphics(electronApp, environment = process.env) {
  if (process.platform !== 'linux') return { mode: 'platform-default' }
  const commandLine = electronApp.commandLine
  const ozonePlatform = commandLine.getSwitchValue('ozone-platform').toLocaleLowerCase('en-US')
  const ozoneHint = commandLine.getSwitchValue('ozone-platform-hint').toLocaleLowerCase('en-US')
  const sessionType = String(environment.XDG_SESSION_TYPE ?? '').toLocaleLowerCase('en-US')
  const explicitX11 = ozonePlatform === 'x11' || ozoneHint === 'x11'
  const nativeWayland = !explicitX11 && (
    ozonePlatform === 'wayland' ||
    ozoneHint === 'wayland' ||
    sessionType === 'wayland' ||
    Boolean(environment.WAYLAND_DISPLAY)
  )

  if (!nativeWayland) return { mode: 'platform-default' }
  if (environment.FANOTES_ENABLE_VULKAN === '1') return { mode: 'wayland-vulkan-explicit' }

  const angleBackend = commandLine.getSwitchValue('use-angle').toLocaleLowerCase('en-US')
  const glBackend = commandLine.getSwitchValue('use-gl').toLocaleLowerCase('en-US')
  const forcedVulkan = angleBackend === 'vulkan'
  const explicitBackend = Boolean(angleBackend || glBackend || commandLine.hasSwitch('disable-gpu'))

  removeSwitchValues(commandLine, 'enable-features', VULKAN_FEATURES)
  mergeSwitchValues(commandLine, 'disable-features', VULKAN_FEATURES)
  // A stale desktop entry or ELECTRON flags must not re-introduce Vulkan into
  // a native Wayland session. OpenGL/EGL remains GPU accelerated. The explicit
  // FANOTES_ENABLE_VULKAN escape hatch above is retained for diagnostics.
  if (forcedVulkan) commandLine.appendSwitch('use-angle', 'gl')
  return { mode: forcedVulkan ? 'wayland-vulkan-overridden' : explicitBackend ? 'wayland-user-backend' : 'wayland-vulkan-disabled' }
}

function readStartupResourceLimits(userDataPath) {
  const fallback = { memoryBudgetMb: 0 }
  if (typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) return fallback
  const target = path.join(userDataPath, 'config.json')
  try {
    const info = fs.lstatSync(target)
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > 2 * 1024 * 1024) return fallback
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'))
    const memoryBudgetMb = parsed?.settings?.memoryBudgetMb
    return {
      memoryBudgetMb: Number.isSafeInteger(memoryBudgetMb) && ALLOWED_MEMORY_BUDGETS_MB.includes(memoryBudgetMb)
        ? memoryBudgetMb
        : 0,
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') console.warn('FaNotes-Ressourcenlimit konnte beim Start nicht gelesen werden:', error?.message ?? error)
    return fallback
  }
}

function configureDesktopGpu(electronApp, environment = process.env, platform = process.platform) {
  const commandLine = electronApp.commandLine
  commandLine.appendSwitch('enable-gpu-rasterization')
  mergeSwitchValues(commandLine, 'enable-features', DESKTOP_GPU_FEATURES)
  // Older school laptops often sit on Chromium's GPU blocklist even though
  // their Intel/AMD chips still composite a notes app correctly.
  // FANOTES_RESPECT_GPU_BLOCKLIST=1 keeps Chromium's own blocklist: a driver on it can stutter when forced on.
  const ignoreGpuBlocklist = platform === 'win32' && environment?.FANOTES_RESPECT_GPU_BLOCKLIST !== '1'
  if (ignoreGpuBlocklist) commandLine.appendSwitch('ignore-gpu-blocklist')
  return { gpuRasterization: true, ignoreGpuBlocklist }
}

function configureLeanChromiumStartup(electronApp, resourceLimits = {}) {
  const commandLine = electronApp.commandLine
  for (const name of [
    'disable-background-networking',
    'disable-breakpad',
    'disable-component-extensions-with-background-pages',
    'disable-component-update',
    'disable-default-apps',
    'disable-domain-reliability',
    'disable-hang-monitor',
    'disable-sync',
    'metrics-recording-only',
    'no-first-run',
  ]) commandLine.appendSwitch(name)
  mergeSwitchValues(commandLine, 'disable-features', UNUSED_CHROMIUM_FEATURES)
  const memoryBudgetMb = ALLOWED_MEMORY_BUDGETS_MB.includes(resourceLimits.memoryBudgetMb)
    ? resourceLimits.memoryBudgetMb
    : 0
  if (memoryBudgetMb) {
    const existingFlags = commandLine.getSwitchValue('js-flags')
      .replace(/(?:^|\s)--max-old-space-size(?:=\d+|\s+\d+)/gu, ' ')
      .trim()
    commandLine.appendSwitch(
      'js-flags',
      [existingFlags, `--max-old-space-size=${memoryBudgetMb}`].filter(Boolean).join(' '),
    )
  }
  return { disabledFeatures: [...UNUSED_CHROMIUM_FEATURES], memoryBudgetMb }
}

function readLinkIfPresent(target) {
  try {
    const info = fs.lstatSync(target)
    if (!info.isSymbolicLink()) return null
    return { info, value: fs.readlinkSync(target) }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

function processExists(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    return true
  }
}

function lockIsProvablyStale(lock) {
  const owner = /^(.*)-(\d+)$/.exec(lock.value)
  if (!owner || owner[1] !== os.hostname()) return false
  const ownerPid = Number(owner[2])
  return Number.isSafeInteger(ownerPid) && ownerPid > 1 && !processExists(ownerPid)
}

function unlinkSymlinkIfPresent(target) {
  try {
    if (!fs.lstatSync(target).isSymbolicLink()) return false
    fs.unlinkSync(target)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function cleanupStaleSingletonLocks(userDataPath) {
  if (process.platform !== 'linux' || typeof userDataPath !== 'string' || !path.isAbsolute(userDataPath)) {
    return { removed: [], reason: 'not-applicable' }
  }
  const lockPath = path.join(userDataPath, 'SingletonLock')
  const lock = readLinkIfPresent(lockPath)
  if (!lock) return { removed: [], reason: 'no-symlink-lock' }
  if (!lockIsProvablyStale(lock)) return { removed: [], reason: 'owner-active-or-uncertain' }

  const removed = []
  // Keep the lock itself until the end. This prevents another starting process
  // from creating fresh cookie/socket links while stale auxiliaries are removed.
  for (const name of SINGLETON_NAMES) {
    const target = path.join(userDataPath, name)
    if (name === 'SingletonLock') {
      const current = readLinkIfPresent(target)
      if (!current || current.value !== lock.value) return { removed, reason: 'lock-changed' }
    }
    if (unlinkSymlinkIfPresent(target)) removed.push(name)
  }
  return { removed, reason: removed.length ? 'stale-owner' : 'nothing-removed' }
}

module.exports = {
  SINGLETON_NAMES,
  VULKAN_FEATURES,
  DESKTOP_GPU_FEATURES,
  ALLOWED_MEMORY_BUDGETS_MB,
  cleanupStaleSingletonLocks,
  configureDesktopGpu,
  configureLeanChromiumStartup,
  configureLinuxDisplay,
  configureLinuxGraphics,
  effectiveDisplayPlatform,
  linuxPackageLauncher,
  relaunchArgsFor,
  configureLinuxInputPlatform,
  hyprlandFocusedMonitorScale,
  hyprlandScaleCachePath,
  readCachedHyprlandScale,
  refreshHyprlandMonitorScale,
  runHyprctlMonitorsAsync,
  linuxOzoneAppRunExecLine,
  linuxAppRunPreamble,
  linuxNodeStart,
  linuxOzoneDesktopExec,
  linuxOzoneLaunchPlan,
  linuxWindowFrameOptions,
  normalizeDeviceScale,
  parseHyprlandBoolOption,
  readCachedZeroScaling,
  readHyprlandForceZeroScaling,
  readHyprlandMonitorScale,
  readHyprlandZeroScalingLive,
  readStartupResourceLimits,
  resolveLinuxDeviceScale,
}
