'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { DELTA_FORMAT, applyDeltaPatch } = require('./delta.cjs')
const { VERSION_PATTERN, compareSemanticVersions, deltaPathname, packagePathname, releaseVisibleOnChannel, versionChannel } = require('./releaseVersion.cjs')
const { createUpdateLocks, isPidAlive } = require('./update-lock.cjs')

const PRODUCT_ORIGIN = 'https://fanotes.fasrv.ch'
const GITHUB_REPOSITORY = 'Nikoheld/FaNotes'
const GITHUB_API_RELEASES = 'https://api.github.com/repos/Nikoheld/FaNotes/releases'
const ALLOWED_UPDATE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

/**
 * Node's fetch (undici) ignores the system / PAC proxy and the OS certificate store, so a school network that only
 * allows HTTPS through a proxy or inspects TLS with an installed root CA breaks updates while the browser works.
 * The request is tried with Node first (unchanged behaviour where it works) and, when it fails at the network level,
 * once more through Electron's Chromium network stack. net.fetch cannot return a manual redirect (it rejects), so
 * the retry follows redirects and refuses any final host that is not an update host.
 */
function createProxyAwareFetch({ primary = (...args) => globalThis.fetch(...args), getNet = defaultElectronNet, allowedHosts } = {}) {
  return async (input, options = {}) => {
    try {
      return await primary(input, options)
    } catch (error) {
      if (options?.signal?.aborted) throw error
      const net = getNet()
      if (!net) throw error
      const url = new URL(String(input))
      const allowed = allowedHosts ?? new Set([...ALLOWED_UPDATE_HOSTS, new URL(PRODUCT_ORIGIN).host])
      if (url.protocol !== 'https:' || !allowed.has(url.host)) throw error
      let response
      try {
        response = await net.fetch(String(input), { ...options, redirect: 'follow' })
      } catch {
        throw error
      }
      const finalHost = (() => { try { return new URL(response.url || String(input)).host } catch { return '' } })()
      if (!allowed.has(finalHost)) {
        await response.body?.cancel?.().catch(() => {})
        throw error
      }
      return response
    }
  }
}

function defaultIsOnline() {
  try {
    const electron = require('electron')
    return typeof electron?.net?.isOnline === 'function' && electron.app?.isReady?.() ? electron.net.isOnline() : true
  } catch {
    return true
  }
}

function defaultElectronNet() {
  try {
    const electron = require('electron')
    const net = electron?.net
    return net && typeof net.fetch === 'function' && electron.app?.isReady?.() ? net : null
  } catch {
    return null
  }
}

const githubReleaseAssetUrl = (version, fileName) => (
  `https://github.com/${GITHUB_REPOSITORY}/releases/download/v${version}/${fileName}`
)
const updateManifestName = (manifestPlatform, channel) => (
  channel === 'stable'
    ? `FaNotes-update-${manifestPlatform}-x64.json`
    : `FaNotes-update-${manifestPlatform}-x64-${channel}.json`
)

// Beta and Nightly also receive a newer Stable release. The GitHub list is
// ordered by publication time, so the choice is the highest visible version
// that actually ships this channel's manifest, not the first matching row.
const pickUpdateRelease = (releases, channel, manifestPlatform) => {
  if (!Array.isArray(releases)) return null
  let best = null
  for (const item of releases) {
    if (!item || item.draft === true || !Array.isArray(item.assets)) continue
    const tagVersion = typeof item.tag_name === 'string' && item.tag_name.startsWith('v') ? item.tag_name.slice(1) : ''
    if (!VERSION_PATTERN.test(tagVersion) || !releaseVisibleOnChannel(tagVersion, channel)) continue
    const kind = versionChannel(tagVersion)
    const assetName = updateManifestName(manifestPlatform, kind)
    const asset = item.assets.find((entry) => entry?.name === assetName && typeof entry.browser_download_url === 'string')
    if (!asset) continue
    if (!best || compareVersions(tagVersion, best.tagVersion) > 0) {
      best = { tagVersion, assetName, asset, kind }
    }
  }
  return best
}
const PLATFORM_RELEASES = Object.freeze({
  linux: Object.freeze({
    api: GITHUB_API_RELEASES,
    manifestPlatform: 'linux',
    userAgentPlatform: 'Linux',
    installationKind: 'managed-appimage',
    primaryPackage: 'appimage',
    deltaPath: (version, channel = 'stable') => deltaPathname('linux', version, channel),
    accept: 'application/vnd.appimage, application/octet-stream;q=0.9',
    packages: Object.freeze({
      appimage: Object.freeze({ label: 'AppImage', fileName: (version) => `FaNotes-${version}-x86_64.AppImage`, pathname: (channel) => packagePathname(channel, 'appimage') }),
      portable: Object.freeze({ label: 'Portable', fileName: (version) => `FaNotes-${version}-x86_64.tar.gz`, pathname: (channel) => packagePathname(channel, 'portable') }),
    }),
  }),
  win32: Object.freeze({
    api: GITHUB_API_RELEASES,
    manifestPlatform: 'windows',
    userAgentPlatform: 'Windows',
    installationKind: 'windows-installer',
    primaryPackage: 'installer',
    deltaPath: (version, channel = 'stable') => deltaPathname('windows', version, channel),
    accept: 'application/vnd.microsoft.portable-executable, application/octet-stream;q=0.9',
    packages: Object.freeze({
      installer: Object.freeze({ label: 'Windows-Installer', fileName: (version) => `FaNotes-Setup-${version}-x64.exe`, pathname: (channel) => packagePathname(channel, 'windows-installer') }),
      portable: Object.freeze({ label: 'Windows Portable', fileName: (version) => `FaNotes-Portable-${version}-x64.exe`, pathname: (channel) => packagePathname(channel, 'windows-portable') }),
    }),
  }),
})
const UPDATE_API = PLATFORM_RELEASES.linux.api
const UPDATE_EVENT = 'fanotes:update-state'
const EXPECTED_KEY_ID = '33006e5c06939bc9'
// Our own server serves a cached copy of the release list, so one GitHub lookup per server TTL covers every
// client. The GitHub API stays as the fallback when the server cannot be reached.
const RELEASE_FEED_URL = `${PRODUCT_ORIGIN}/api/v1/updates/releases`
const FEED_TAG_PATTERN = /^v[0-9A-Za-z.+-]{1,100}$/u
const FEED_MANIFEST_NAME = /^FaNotes-update-(?:linux|windows)-x64(?:-beta|-nightly)?\.json$/u
const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const MAX_MANIFEST_BYTES = 512 * 1024
// The GitHub release index is not the manifest. Thirty releases already
// exceed 512 KiB, which made every beta and nightly check fail before the
// manifest was downloaded. The manifest file itself stays at the smaller cap.
const MAX_RELEASE_LIST_BYTES = 4 * 1024 * 1024
const MIN_PACKAGE_BYTES = 10 * 1024 * 1024
const MAX_PACKAGE_BYTES = 1024 * 1024 * 1024
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const RELEASE_CACHE_FILE = 'release-cache.json'
const INSTALL_RESULT_FILE = 'install-result.json'
// The helper writes HELPER_STARTED_FILE as its very first action. The app only
// quits for an install once it has seen that marker for its own attempt.
const HELPER_STARTED_FILE = 'helper-started.json'
// Written before the helper is started and evaluated on the next start: an
// attempt that left no result and no newer version behind counts as failed.
const INSTALL_ATTEMPT_FILE = 'install-attempt.json'
const HELPER_START_TIMEOUT_MS = 8_000
const WINDOWS_LAUNCHER_TIMEOUT_MS = 15_000
const MAX_INSTALL_LOG_BYTES = 256 * 1024
/** Short first poll so a staged update can be adopted before the user settles in. */
const INITIAL_CHECK_DELAY_MS = 2_500
const RETRY_DELAYS_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000]
const DOWNLOAD_TIMEOUT_MS = 45 * 60 * 1000
const DOWNLOAD_IDLE_MS = 12_000
const MAX_DOWNLOAD_ATTEMPTS = 200
const MAX_ZERO_PROGRESS_STALLS = 4
const RETRYABLE_TRANSFER_CODES = new Set([
  'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'ECONNREFUSED',
  'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CLOSED',
  'ERR_STREAM_PREMATURE_CLOSE',
])
// The helper runs the installer silently and starts FaNotes itself after the
// self-test, so NSIS never launches the app on its own (`--force-run`).
const WINDOWS_INSTALLER_ARGS = Object.freeze(['/S', '--updated'])
const INSTALL_MODES = Object.freeze(['relaunch', 'quiet'])

// Launch switches that belong to one run only and must not be repeated when
// the updater (or an update-triggered relaunch) starts the new version.
const ONE_SHOT_SWITCH = /^--(?:fanotes-|remote-debugging-|inspect|updated$|squirrel-|type=|original-process-start-time|enable-crash-reporter|crashpad-handler-pid)/u
const MAX_RELAUNCH_ARGS = 64
const MAX_RELAUNCH_ARG_LENGTH = 1024

/**
 * The Chromium/Electron switches the user started this process with (for
 * example --use-gl, --use-angle, --force-device-scale-factor, --ozone-platform,
 * --disable-features) so a relaunch behaves like the original start. File and
 * URL arguments, one-shot FaNotes arguments and debugging ports are dropped.
 * @param {string[]} argv process.argv; element 0 is the executable
 */
const collectRelaunchArgs = (argv, env = process.env) => {
  if (!Array.isArray(argv)) return []
  const kept = []
  // The launcher puts --ozone-platform on the command line itself (electron/display-mode.cjs). Handing it to the new
  // version would freeze today's choice; the new launcher decides again. A flag the person typed stays.
  const launcherOzone = env?.FANOTES_DISPLAY_APPLIED === '1'
  for (const arg of argv.slice(1)) {
    if (typeof arg !== 'string' || arg.length < 3 || arg.length > MAX_RELAUNCH_ARG_LENGTH) continue
    if (!arg.startsWith('--') || arg.includes('\0') || /[\r\n]/u.test(arg)) continue
    if (ONE_SHOT_SWITCH.test(arg)) continue
    if (launcherOzone && /^--ozone-platform(?:-hint)?=/u.test(arg)) continue
    kept.push(arg)
    if (kept.length >= MAX_RELAUNCH_ARGS) break
  }
  return kept
}

// Shared by the Windows helpers. Every helper writes install-result.json next
// to its log, releases install.lock in the same directory when it ends, and
// runs the installed program once with --fanotes-self-test: a headless start
// that writes self-test.json with its version and exits. "quiet" (install on
// quit, background install) never opens a window; "relaunch" (install at
// launch) starts the new version afterwards.
const WINDOWS_HELPER_COMMON = String.raw`
$root = Split-Path -Parent $ResultFile
# First action: tell the waiting app that this helper really runs.
try {
  [System.IO.File]::WriteAllText((Join-Path $root 'helper-started.json'), ('{"attempt":"' + ($AttemptId -replace '[^a-f0-9]', '') + '","pid":' + $PID + '}'))
} catch { }
$ErrorActionPreference = 'Stop'
$selfTestFile = Join-Path $root 'self-test.json'
$lockFile = Join-Path $root 'install.lock'
$launchRequestFile = Join-Path $root 'launch-request.json'

# The user's Chromium switches (base64 of a JSON array) the old instance was
# started with, plus --fanotes-updated-from, quoted for Start-Process.
function Get-RelaunchArguments {
  $list = @()
  if ($LaunchArgs) {
    try {
      $decoded = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($LaunchArgs))
      # Windows PowerShell 5.1 returns a JSON array as ONE object; the ForEach-Object stage unrolls it.
      foreach ($item in @(ConvertFrom-Json -InputObject $decoded | ForEach-Object { $_ })) { if ($item -is [string] -and $item.StartsWith('--')) { $list += $item } }
    } catch { }
  }
  $list += "--fanotes-updated-from=$FromVersion"
  # CommandLineToArgvW rules: backslashes before a quote (or before the closing quote) are doubled.
  return @($list | ForEach-Object { '"' + (($_ -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' })
}

function Write-Log([string]$Message) {
  Add-Content -LiteralPath $LogFile -Value "$(Get-Date -Format o) $Message" -Encoding UTF8
}

# .NET instead of Get-FileHash: the cmdlet is missing when a PowerShell 7
# module path leaks into Windows PowerShell 5.1.
function File-Sha256([string]$Path) {
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
      return ([System.BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
  } finally { $stream.Dispose() }
}

function Write-Result([bool]$Ok, [string]$Reason) {
  $value = [ordered]@{ ok = $Ok; version = $ToVersion; fromVersion = $FromVersion; mode = $Mode; reason = $Reason; at = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress
  $temporary = "$ResultFile.tmp"
  [System.IO.File]::WriteAllText($temporary, $value)
  Move-Item -LiteralPath $temporary -Destination $ResultFile -Force
}

function Wait-ForExit([int]$ProcessId, [int]$Seconds) {
  if ($ProcessId -le 0) { return }
  $deadline = (Get-Date).AddSeconds($Seconds)
  while (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) {
    if ((Get-Date) -gt $deadline) { throw 'FaNotes did not stop in time.' }
    Start-Sleep -Milliseconds 200
  }
}

function Move-WithRetry([string]$From, [string]$To) {
  $deadline = (Get-Date).AddSeconds(60)
  while ($true) {
    try {
      Move-Item -LiteralPath $From -Destination $To -Force
      return
    } catch {
      if ((Get-Date) -gt $deadline) { throw }
      Start-Sleep -Milliseconds 500
    }
  }
}

function Invoke-SelfTest([string]$Program) {
  Remove-Item -LiteralPath $selfTestFile -Force -ErrorAction SilentlyContinue
  $env:FANOTES_SELF_TEST_FILE = $selfTestFile
  try {
    $process = Start-Process -FilePath $Program -ArgumentList '--fanotes-self-test' -PassThru -WindowStyle Hidden
    if (-not $process.WaitForExit(180000)) {
      try { $process.Kill() } catch { }
      return $false
    }
  } catch {
    return $false
  } finally {
    Remove-Item Env:\FANOTES_SELF_TEST_FILE -ErrorAction SilentlyContinue
  }
  if (-not (Test-Path -LiteralPath $selfTestFile -PathType Leaf)) { return $false }
  try {
    $report = Get-Content -LiteralPath $selfTestFile -Raw | ConvertFrom-Json
  } catch {
    return $false
  }
  return ($report.ok -eq $true -and $report.version -eq $ToVersion)
}

# An app started during a background install waited for install.lock and
# may have been closed by the installer. Start it once the files are in place.
function Complete-LaunchRequest([string]$Program) {
  if ($Mode -ne 'quiet' -or -not (Test-Path -LiteralPath $launchRequestFile -PathType Leaf)) { return }
  $request = $null
  try { $request = Get-Content -LiteralPath $launchRequestFile -Raw | ConvertFrom-Json } catch { }
  Remove-Item -LiteralPath $launchRequestFile -Force -ErrorAction SilentlyContinue
  if ($request -and $request.pid -and (Get-Process -Id ([int]$request.pid) -ErrorAction SilentlyContinue)) { return }
  Start-Process -FilePath $Program | Out-Null
}

if ($Mode -ne 'relaunch' -and $Mode -ne 'quiet') { exit 9 }
`

// Replaces one file (resources\app.asar for a delta update, or the portable
// .exe) after FaNotes exited, self-tests the result and restores the backup
// when the new version does not come up.
const WINDOWS_DELTA_HELPER = `param(
  [Parameter(Mandatory=$true)][int]$ParentPid,
  [Parameter(Mandatory=$true)][string]$Target,
  [Parameter(Mandatory=$true)][string]$Staged,
  [Parameter(Mandatory=$true)][string]$ExpectedSha,
  [Parameter(Mandatory=$true)][string]$FromVersion,
  [Parameter(Mandatory=$true)][string]$ToVersion,
  [Parameter(Mandatory=$true)][string]$Executable,
  [Parameter(Mandatory=$true)][string]$LogFile,
  [Parameter(Mandatory=$true)][string]$ResultFile,
  [Parameter(Mandatory=$true)][string]$Mode,
  [string]$LaunchArgs = '',
  [int]$StubPid = 0,
  [string]$AttemptId = ''
)
${WINDOWS_HELPER_COMMON}
$temporary = "$Target.fanotes-new"
$backup = "$Target.fanotes-backup"

try {
  Write-Log "FaNotes update helper started ($Mode)"
  Wait-ForExit $ParentPid 120
  Wait-ForExit $StubPid 120
  if (-not (Test-Path -LiteralPath $Staged -PathType Leaf)) { throw 'The staged file is missing.' }
  if ((File-Sha256 $Staged) -ne $ExpectedSha) { throw 'The staged file checksum is invalid.' }

  Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath $Staged -Destination $temporary -Force
  if ((File-Sha256 $temporary) -ne $ExpectedSha) { throw 'The copied file checksum is invalid.' }
  Move-WithRetry $Target $backup
  try {
    Move-Item -LiteralPath $temporary -Destination $Target -Force
  } catch {
    Move-Item -LiteralPath $backup -Destination $Target -Force
    throw
  }

  if (Invoke-SelfTest $Executable) {
    Remove-Item -LiteralPath $backup,$Staged -Force -ErrorAction SilentlyContinue
    Write-Result $true 'installed'
    Write-Log "update to $ToVersion installed successfully"
    if ($Mode -eq 'relaunch') {
      Start-Process -FilePath $Executable -ArgumentList (Get-RelaunchArguments) | Out-Null
    } else {
      Complete-LaunchRequest $Executable
    }
    exit 0
  }

  Write-Log "the self-test of $ToVersion failed; rolling back"
  Remove-Item -LiteralPath $Target -Force -ErrorAction SilentlyContinue
  Move-Item -LiteralPath $backup -Destination $Target -Force
  Write-Result $false 'self-test-failed'
  if ($Mode -eq 'relaunch') {
    Start-Process -FilePath $Executable -ArgumentList "--fanotes-update-rollback=$ToVersion" | Out-Null
  } else {
    Complete-LaunchRequest $Executable
  }
  exit 18
} catch {
  Write-Log "update failed: $($_.Exception.Message)"
  if (Test-Path -LiteralPath $backup -PathType Leaf) {
    Remove-Item -LiteralPath $Target -Force -ErrorAction SilentlyContinue
    Move-Item -LiteralPath $backup -Destination $Target -Force
    Write-Log "previous file restored after helper failure"
  }
  try { Write-Result $false 'helper-failed' } catch { }
  if ($Mode -eq 'relaunch') {
    Start-Process -FilePath $Executable -ArgumentList "--fanotes-update-rollback=$ToVersion" -ErrorAction SilentlyContinue | Out-Null
  }
  exit 19
} finally {
  Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue
}
`
const WINDOWS_SWAP_HELPER = WINDOWS_DELTA_HELPER

// Full update of the per-user NSIS installation. NSIS keeps the previous
// files until the new ones are written (atomicRMDir) and restores them when
// it fails. A version that installs but fails the self-test cannot be rolled
// back (the installer leaves no copy of the old files): it is reported as
// 'installed-self-test-failed', never as restored, and never retried.
const WINDOWS_INSTALLER_HELPER = `param(
  [Parameter(Mandatory=$true)][int]$ParentPid,
  [Parameter(Mandatory=$true)][string]$Installer,
  [Parameter(Mandatory=$true)][string]$ExpectedSha,
  [Parameter(Mandatory=$true)][string]$FromVersion,
  [Parameter(Mandatory=$true)][string]$ToVersion,
  [Parameter(Mandatory=$true)][string]$Executable,
  [Parameter(Mandatory=$true)][string]$LogFile,
  [Parameter(Mandatory=$true)][string]$ResultFile,
  [Parameter(Mandatory=$true)][string]$Mode,
  [string]$LaunchArgs = '',
  [string]$AttemptId = ''
)
${WINDOWS_HELPER_COMMON}
try {
  Write-Log "FaNotes installer helper started ($Mode)"
  Wait-ForExit $ParentPid 120
  if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { throw 'The staged installer is missing.' }
  if ((File-Sha256 $Installer) -ne $ExpectedSha) { throw 'The staged installer checksum is invalid.' }
  $process = Start-Process -FilePath $Installer -ArgumentList ${WINDOWS_INSTALLER_ARGS.map((arg) => `'${arg}'`).join(',')} -PassThru -WindowStyle Hidden
  $null = $process.Handle
  if (-not $process.WaitForExit(900000)) { throw 'The installer did not finish within 15 minutes.' }
  if ($process.ExitCode -ne 0) { throw "The installer ended with exit code $($process.ExitCode)." }

  if (Invoke-SelfTest $Executable) {
    Remove-Item -LiteralPath $Installer -Force -ErrorAction SilentlyContinue
    Write-Result $true 'installed'
    Write-Log "update to $ToVersion installed successfully"
    if ($Mode -eq 'relaunch') {
      Start-Process -FilePath $Executable -ArgumentList (Get-RelaunchArguments) | Out-Null
    } else {
      Complete-LaunchRequest $Executable
    }
    exit 0
  }
  # The installer replaced the previous files and no copy of them is kept, so
  # nothing can be restored here. Report that honestly (the app tells the user
  # to reinstall) instead of claiming a rollback.
  Write-Log "the self-test of $ToVersion failed after the installer; the previous version was NOT restored"
  Write-Result $false 'installed-self-test-failed'
  if ($Mode -eq 'relaunch' -and (Test-Path -LiteralPath $Executable -PathType Leaf)) {
    Start-Process -FilePath $Executable -ArgumentList "--fanotes-update-rollback=$ToVersion" | Out-Null
  }
  exit 18
} catch {
  Write-Log "installer update failed: $($_.Exception.Message)"
  try { Write-Result $false 'installer-failed' } catch { }
  if ($Mode -eq 'relaunch' -and (Test-Path -LiteralPath $Executable -PathType Leaf)) {
    Start-Process -FilePath $Executable -ArgumentList "--fanotes-update-rollback=$ToVersion" -ErrorAction SilentlyContinue | Out-Null
  }
  exit 19
} finally {
  Remove-Item -LiteralPath $lockFile -Force -ErrorAction SilentlyContinue
}
`

// Starts a Windows install helper so that it outlives FaNotes. Node starts a
// child either inside its job object (KILL_ON_JOB_CLOSE: it dies with
// FaNotes) or, with `detached`, as DETACHED_PROCESS without any console, and
// Windows PowerShell 5.1 started that way was seen to exit 0 without running
// its script (Windows 11 26200). This launcher is an ordinary hidden child with
// a console of its own. The helper it starts gets its own hidden console and
// leaves FaNotes' job: libuv creates that job with SILENT_BREAKAWAY_OK, so the
// children of its members are not part of it. If Start-Process fails, the
// helper is created through WMI (outside FaNotes' process tree altogether).
// -Arguments is base64 of a JSON array; the launcher prints pid=<n> via=<how>.
const WINDOWS_LAUNCHER = String.raw`param(
  [Parameter(Mandatory=$true)][string]$Arguments,
  [string]$Method = 'auto'
)
$ErrorActionPreference = 'Stop'
$program = [System.Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
$parsed = ConvertFrom-Json -InputObject ([System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Arguments)))
# CommandLineToArgvW rules: backslashes before a quote (or before the closing quote) are doubled.
$quoted = foreach ($item in $parsed) { '"' + (([string]$item -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }
$line = @($quoted) -join ' '
if ($Method -ne 'cim') {
  try {
    $process = Start-Process -FilePath $program -ArgumentList $line -WindowStyle Hidden -PassThru
    [Console]::Out.WriteLine("pid=$($process.Id) via=start-process")
    exit 0
  } catch {
    [Console]::Error.WriteLine("start-process: $($_.Exception.Message)")
  }
}
try {
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ('"' + $program + '" ' + $line); ProcessStartupInformation = $startup }
  if ($created.ReturnValue -eq 0) {
    [Console]::Out.WriteLine("pid=$($created.ProcessId) via=cim")
    exit 0
  }
  [Console]::Error.WriteLine("cim: return value $($created.ReturnValue)")
} catch {
  [Console]::Error.WriteLine("cim: $($_.Exception.Message)")
}
exit 3
`

// Linux AppImage swap. Arguments: parent pid, target, staged file, SHA-256,
// from and to version, log file, result file, mode. The self-test runs with
// the headless Ozone platform, so it also works without a display (systemd
// user timer). install.lock and self-test.json live next to the result file.
const INSTALL_HELPER = `#!/bin/sh
set -eu

parent_pid="$1"
target="$2"
staged="$3"
expected_sha="$4"
from_version="$5"
to_version="$6"
log_file="$7"
result_file="$8"
mode="\${9:-relaunch}"
# Arguments 10 and up are the user's launch switches; they are repeated
# verbatim as separate words, never re-parsed by the shell.
if [ "$#" -ge 9 ]; then shift 9; else shift "$#"; fi
root="$(dirname -- "$result_file")"
self_test_file="$root/self-test.json"
lock_file="$root/install.lock"
# First action: tell the waiting app that this helper really runs.
printf '{"attempt":"%s","pid":%s}\\n' "\${FANOTES_HELPER_ATTEMPT:-}" "$$" >"$root/helper-started.json" 2>/dev/null || true

exec >>"$log_file" 2>&1
lock_held=1
release_lock() {
  if [ "$lock_held" -eq 1 ]; then rm -f -- "$lock_file"; fi
  lock_held=0
}
trap release_lock EXIT
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) FaNotes update helper started ($mode)"

case "$parent_pid" in *[!0-9]*|'') echo "invalid parent pid"; exit 10;; esac
case "$expected_sha" in *[!0-9a-f]*|'') echo "invalid checksum"; exit 11;; esac
case "$mode" in relaunch|quiet) ;; *) echo "invalid mode"; exit 9;; esac
# Files of update-lock.cjs. Only a FaNotes that opens from now on may ask for the window.
launch_request_file="$root/launch-request.json"
instance_file="$root/app-instance.json"
app_started_file="$root/app-started.json"
if [ "$mode" = relaunch ]; then rm -f -- "$launch_request_file"; fi

write_result() {
  result_tmp="\${result_file}.tmp.$$"
  printf '{"ok":%s,"version":"%s","fromVersion":"%s","mode":"%s","reason":"%s","at":"%s"}\\n' "$1" "$to_version" "$from_version" "$mode" "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$result_tmp"
  mv -- "$result_tmp" "$result_file"
}

self_test() {
  rm -f -- "$self_test_file"
  if command -v timeout >/dev/null 2>&1; then
    FANOTES_SELF_TEST_FILE="$self_test_file" timeout 180 "$target" --fanotes-self-test --ozone-platform=headless >/dev/null 2>&1 </dev/null || return 1
  else
    FANOTES_SELF_TEST_FILE="$self_test_file" "$target" --fanotes-self-test --ozone-platform=headless >/dev/null 2>&1 </dev/null || return 1
  fi
  [ -f "$self_test_file" ] || return 1
  grep -qF "\\"version\\":\\"$to_version\\"" "$self_test_file" && grep -qF '"ok":true' "$self_test_file"
}

wait_count=0
while kill -0 "$parent_pid" 2>/dev/null; do
  wait_count=$((wait_count + 1))
  if [ "$wait_count" -gt 600 ]; then
    echo "application did not stop within 120 seconds"
    write_result false app-did-not-quit || true
    exit 12
  fi
  sleep 0.2
done

# Any failure before the swap leaves the installed version untouched: say why, drop the half-written copy and
# start the old version again (a quitting update must never make the app vanish). The original launcher
# (tar.gz or distro install migrated to a user AppImage) is the fallback when no target exists yet.
temporary="\${target}.fanotes-new.$$"
backup="\${target}.fanotes-backup"
fail() {
  fail_reason="$1"
  fail_code="$2"
  shift 2
  rm -f -- "$temporary"
  write_result false "$fail_reason" || true
  if [ "$mode" = relaunch ]; then
    launch="$target"
    if [ ! -x "$launch" ] || [ -L "$launch" ]; then launch="\${FANOTES_FALLBACK_EXEC:-}"; fi
    if [ -n "$launch" ] && [ -x "$launch" ]; then "$launch" "$@" >/dev/null 2>&1 & fi
  fi
  exit "$fail_code"
}

if [ ! -f "$staged" ] || [ -L "$staged" ]; then
  echo "staged AppImage is missing or unsafe"
  fail staged-missing 13 "$@"
fi

actual_sha="$(sha256sum -- "$staged" | awk '{print $1}')" || actual_sha=""
if [ "$actual_sha" != "$expected_sha" ]; then
  echo "staged AppImage checksum mismatch"
  fail checksum 14 "$@"
fi

target_dir="$(dirname -- "$target")"
if ! mkdir -p -- "$target_dir"; then
  echo "could not create the install directory"
  fail install-dir 19 "$@"
fi
if [ -L "$target" ]; then
  echo "refusing to replace a symbolic link"
  fail symlink 15 "$@"
fi

rm -f -- "$temporary"
if ! cp -- "$staged" "$temporary"; then
  echo "could not copy the update next to the installed file (disk full or read-only?)"
  fail copy-failed 20 "$@"
fi
if ! chmod 0755 "$temporary"; then
  echo "could not make the update executable"
  fail copy-failed 20 "$@"
fi

copied_sha="$(sha256sum -- "$temporary" | awk '{print $1}')" || copied_sha=""
if [ "$copied_sha" != "$expected_sha" ]; then
  echo "copied AppImage checksum mismatch"
  fail checksum 16 "$@"
fi
# Make the new file durable before it replaces the old one.
if command -v sync >/dev/null 2>&1; then sync || true; fi

# The old file is kept as a hard link (or a copy), then replaced by one atomic rename: at every instant the target
# path holds either the old or the new complete file, even if the power fails in between.
had_previous=0
rm -f -- "$backup"
if [ -e "$target" ]; then
  if ! ln -- "$target" "$backup" 2>/dev/null; then
    if ! cp -p -- "$target" "$backup"; then
      echo "could not keep a backup of the installed version"
      fail backup-failed 21 "$@"
    fi
  fi
  had_previous=1
fi

if ! mv -f -- "$temporary" "$target"; then
  rm -f -- "$backup"
  echo "atomic replacement failed"
  fail replace-failed 17 "$@"
fi

# True while the process named by a lock file runs.
names_live_process() {
  live_pid="$(sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p' "$1" 2>/dev/null | head -n 1)"
  [ -n "$live_pid" ] && kill -0 "$live_pid" 2>/dev/null
}
names_new_version() { grep -qF "\\"version\\":\\"$to_version\\"" "$1" 2>/dev/null; }

# Watches the new version for 8 seconds. It is good when it still runs then. One that ended earlier is good only if it
# ended cleanly and for a known reason: it had shown its window (the user closed it), it is installing the next update,
# or another FaNotes was open already (only one runs per profile, a second start ends at once).
watch_new_version() {
  ticks=0
  while kill -0 "$new_pid" 2>/dev/null; do
    if [ "$ticks" -ge 40 ]; then return 0; fi
    ticks=$((ticks + 1))
    sleep 0.2
  done
  exit_code=0
  wait "$new_pid" || exit_code=$?
  ticks=0
  while [ "$ticks" -lt 40 ]; do
    if names_live_process "$instance_file"; then
      if names_new_version "$instance_file" || [ "$exit_code" -eq 0 ]; then echo "FaNotes was already open"; return 0; fi
    fi
    if [ "$exit_code" -ne 0 ]; then break; fi
    if names_new_version "$app_started_file"; then echo "the new version was closed by the user"; return 0; fi
    if names_live_process "$lock_file"; then echo "the next update is being installed"; return 0; fi
    ticks=$((ticks + 1))
    sleep 0.2
  done
  echo "the new version ended early (exit code $exit_code)"
  return 1
}

healthy=0
if self_test; then
  healthy=1
  # Before the lock goes: a FaNotes that waits for it reads this result.
  write_result true installed
  if [ "$mode" = relaunch ]; then
    if names_live_process "$launch_request_file"; then
      # The user opened FaNotes meanwhile. That window waits for the lock and goes on with the new version by itself.
      echo "FaNotes was opened during the update"
    else
      rm -f -- "$app_started_file"
      # The new version opens its window only once the lock is free.
      release_lock
      "$target" "$@" --fanotes-updated-from="$from_version" >/dev/null 2>&1 &
      new_pid=$!
      watch_new_version || healthy=0
    fi
  fi
fi

if [ "$healthy" -eq 1 ]; then
  if command -v sync >/dev/null 2>&1; then sync || true; fi
  # The result is written already, and the new version may have read it.
  rm -f -- "$backup" "$staged"
  echo "update to $to_version installed successfully"
  exit 0
fi

echo "the new version did not start; rolling back"
if [ "$had_previous" -eq 1 ] && [ -f "$backup" ]; then
  mv -f -- "$backup" "$target"
  write_result false self-test-failed
  if [ "$mode" = relaunch ]; then
    "$target" "$@" --fanotes-update-rollback="$to_version" >/dev/null 2>&1 &
  fi
else
  rm -f -- "$target"
  write_result false self-test-failed
  # First managed install failed: drop its launcher entry and start the original install again.
  if [ -n "\${FANOTES_MANAGED_DESKTOP:-}" ] && grep -qF 'X-FaNotes-Managed=true' "$FANOTES_MANAGED_DESKTOP" 2>/dev/null; then rm -f -- "$FANOTES_MANAGED_DESKTOP"; fi
  if [ "$mode" = relaunch ] && [ -n "\${FANOTES_FALLBACK_EXEC:-}" ] && [ -x "$FANOTES_FALLBACK_EXEC" ]; then
    "$FANOTES_FALLBACK_EXEC" "$@" >/dev/null 2>&1 &
  fi
fi
exit 18
`

const stableStringify = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

const compareVersions = (left, right) => {
  if (!VERSION_PATTERN.test(left) || !VERSION_PATTERN.test(right)) throw new Error('Ungültige Versionsnummer.')
  return compareSemanticVersions(left, right)
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The fields pickUpdateRelease reads, for the small ETag cache of the release list. */
const reduceReleaseList = (releases) => (Array.isArray(releases) ? releases : [])
  .filter(isPlainObject)
  .slice(0, 101)
  .map((item) => ({
    tag_name: typeof item.tag_name === 'string' ? item.tag_name.slice(0, 120) : '',
    draft: item.draft === true,
    assets: (Array.isArray(item.assets) ? item.assets : [])
      .filter((asset) => isPlainObject(asset) && typeof asset.name === 'string' && asset.name.startsWith('FaNotes-update-') && typeof asset.browser_download_url === 'string')
      .slice(0, 16)
      .map((asset) => ({ name: asset.name.slice(0, 120), browser_download_url: asset.browser_download_url.slice(0, 400) })),
  }))

/**
 * Validates the server's release list as strictly as the GitHub list is used: unknown shapes are refused,
 * and every manifest URL must be the exact canonical GitHub release URL for its tag and name. The result has
 * the shape pickUpdateRelease reads, which then runs the same checks as for GitHub's own answer.
 */
const parseReleaseFeed = (feed) => {
  if (!isPlainObject(feed) || feed.schemaVersion !== 1 || !Array.isArray(feed.releases) || feed.releases.length > 101) {
    throw new Error('Die Release-Liste des Update-Servers ist ungültig.')
  }
  const seen = new Set()
  return feed.releases.map((item) => {
    if (!isPlainObject(item) || typeof item.tag !== 'string' || !FEED_TAG_PATTERN.test(item.tag) || typeof item.prerelease !== 'boolean') {
      throw new Error('Die Release-Liste des Update-Servers ist ungültig.')
    }
    const version = item.tag.slice(1)
    if (!VERSION_PATTERN.test(version) || seen.has(item.tag) || !Array.isArray(item.assets) || item.assets.length > 16) {
      throw new Error('Die Release-Liste des Update-Servers ist ungültig.')
    }
    seen.add(item.tag)
    return {
      tag_name: item.tag,
      draft: false,
      assets: item.assets.map((asset) => {
        if (
          !isPlainObject(asset) || typeof asset.name !== 'string' || !FEED_MANIFEST_NAME.test(asset.name) ||
          !Number.isSafeInteger(asset.size) || asset.size < 0 || asset.size > MAX_MANIFEST_BYTES ||
          asset.url !== githubReleaseAssetUrl(version, asset.name)
        ) throw new Error('Die Release-Liste des Update-Servers ist ungültig.')
        return { name: asset.name, browser_download_url: asset.url }
      }),
    }
  })
}

const strictBase64 = (value) => {
  if (typeof value !== 'string' || value.length < 64 || value.length > 256 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return null
  const decoded = Buffer.from(value, 'base64')
  return decoded.toString('base64') === value ? decoded : null
}

const assertGithubReleaseUrl = (value, version, fileName, label) => {
  let parsedUrl
  try {
    parsedUrl = new URL(value)
  } catch {
    throw new Error(`${label} ist ungültig.`)
  }
  const expected = new URL(githubReleaseAssetUrl(version, fileName))
  if (
    parsedUrl.protocol !== 'https:' || parsedUrl.host !== expected.host || parsedUrl.pathname !== expected.pathname ||
    parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash
  ) {
    throw new Error(`${label} ist nicht vertrauenswürdig.`)
  }
  return parsedUrl.href
}

const validatePackage = (candidate, version, kind, platformConfig) => {
  const descriptor = platformConfig?.packages?.[kind]
  if (!descriptor) throw new Error('Das Update-Manifest enthält einen unbekannten Pakettyp.')
  if (!isPlainObject(candidate)) throw new Error(`Das ${descriptor.label}-Paket fehlt im Update-Manifest.`)
  const expectedName = descriptor.fileName(version)
  if (candidate.fileName !== expectedName) throw new Error(`Der ${descriptor.label}-Dateiname ist ungültig.`)
  if (!Number.isSafeInteger(candidate.sizeBytes) || candidate.sizeBytes < MIN_PACKAGE_BYTES || candidate.sizeBytes > MAX_PACKAGE_BYTES) {
    throw new Error(`Die ${descriptor.label}-Dateigröße ist ungültig.`)
  }
  if (typeof candidate.sha256 !== 'string' || !SHA256_PATTERN.test(candidate.sha256)) {
    throw new Error(`Die ${descriptor.label}-Prüfsumme ist ungültig.`)
  }
  return {
    fileName: candidate.fileName,
    sizeBytes: candidate.sizeBytes,
    sha256: candidate.sha256,
    url: assertGithubReleaseUrl(candidate.url, version, expectedName, `Die ${descriptor.label}-Downloadadresse`),
  }
}

const validateDeltaFile = (candidate, label, expectedKind) => {
  if (!isPlainObject(candidate) || candidate.kind !== expectedKind) throw new Error(`Die ${label}-Beschreibung des Delta-Updates ist ungültig.`)
  if (!Number.isSafeInteger(candidate.sizeBytes) || candidate.sizeBytes <= 0 || candidate.sizeBytes > MAX_PACKAGE_BYTES) throw new Error(`Die ${label}-Größe des Delta-Updates ist ungültig.`)
  if (typeof candidate.sha256 !== 'string' || !SHA256_PATTERN.test(candidate.sha256)) throw new Error(`Die ${label}-Prüfsumme des Delta-Updates ist ungültig.`)
  return {
    kind: candidate.kind,
    sizeBytes: candidate.sizeBytes,
    sha256: candidate.sha256,
    ...(label === 'Zieldatei' ? { fileName: candidate.fileName } : {}),
  }
}

const validateDelta = (candidate, payload, platformConfig, packages) => {
  if (candidate == null) return null
  if (!isPlainObject(candidate) || candidate.format !== DELTA_FORMAT) throw new Error('Das Update-Manifest enthält ein unbekanntes Delta-Format.')
  const expectedFileName = `FaNotes-Delta-${payload.platform}-x64-${payload.currentVersion}-to-${payload.latestVersion}.fndelta`
  if (candidate.fileName !== expectedFileName) throw new Error('Der Dateiname des Delta-Updates ist ungültig.')
  if (!Number.isSafeInteger(candidate.sizeBytes) || candidate.sizeBytes < 256 || candidate.sizeBytes > MAX_PACKAGE_BYTES) throw new Error('Die Größe des Delta-Updates ist ungültig.')
  if (typeof candidate.sha256 !== 'string' || !SHA256_PATTERN.test(candidate.sha256)) throw new Error('Die Prüfsumme des Delta-Updates ist ungültig.')
  const deltaUrl = assertGithubReleaseUrl(candidate.url, payload.latestVersion, expectedFileName, 'Die Adresse des Delta-Updates')
  const expectedKind = payload.platform === 'linux' ? 'appimage' : 'app-asar'
  const source = validateDeltaFile(candidate.source, 'Quelldatei', expectedKind)
  const target = validateDeltaFile(candidate.target, 'Zieldatei', expectedKind)
  const expectedTargetName = payload.platform === 'linux' ? packages.appimage.fileName : 'app.asar'
  if (target.fileName !== expectedTargetName) throw new Error('Die Zieldatei des Delta-Updates ist ungültig.')
  if (payload.platform === 'linux' && (target.sizeBytes !== packages.appimage.sizeBytes || target.sha256 !== packages.appimage.sha256)) {
    throw new Error('Das Delta-Ziel stimmt nicht mit dem signierten AppImage überein.')
  }
  return {
    format: DELTA_FORMAT,
    fileName: candidate.fileName,
    sizeBytes: candidate.sizeBytes,
    sha256: candidate.sha256,
    url: deltaUrl,
    source,
    target,
  }
}

/**
 * `expectedChannel` is the kind of the release that was picked and
 * `expectedVersion` its tag version. The signed `latestVersion` must be that
 * tag, and its kind must be the manifest's channel: an older signed manifest
 * re-attached to a newer release, or one channel's manifest offered as
 * another's, is refused even on a fresh profile that has no highest-seen
 * version yet.
 */
const verifyManifest = (candidate, currentVersion, publicKeyPem, targetPlatform = process.platform, expectedKeyId = EXPECTED_KEY_ID, expectedChannel = 'stable', expectedVersion = null) => {
  const platformConfig = PLATFORM_RELEASES[targetPlatform]
  if (!platformConfig) throw new Error('Automatische Updates werden auf dieser Plattform nicht unterstützt.')
  if (!isPlainObject(candidate) || !isPlainObject(candidate.signature)) throw new Error('Das Update-Manifest ist ungültig.')
  const signature = candidate.signature
  if (signature.algorithm !== 'ed25519' || signature.keyId !== expectedKeyId) {
    throw new Error('Das Update-Manifest wurde mit einem unbekannten Schlüssel signiert.')
  }
  const signatureBytes = strictBase64(signature.value)
  if (!signatureBytes) throw new Error('Die Signatur des Update-Manifests ist ungültig.')
  const payload = { ...candidate }
  delete payload.signature
  let verified = false
  try {
    verified = crypto.verify(null, Buffer.from(stableStringify(payload)), publicKeyPem, signatureBytes)
  } catch {
    verified = false
  }
  if (!verified) throw new Error('Die kryptografische Signatur des Updates ist ungültig.')

  if (
    payload.schemaVersion !== 1 || payload.product !== 'FaNotes' || payload.channel !== expectedChannel || !['stable', 'beta', 'nightly'].includes(payload.channel) ||
    payload.platform !== platformConfig.manifestPlatform || payload.arch !== 'x64'
  ) throw new Error('Das Update-Manifest ist nicht für diese FaNotes-Ausgabe bestimmt.')
  if (typeof payload.latestVersion !== 'string' || !VERSION_PATTERN.test(payload.latestVersion)) throw new Error('Die angebotene Version ist ungültig.')
  if (versionChannel(payload.latestVersion) !== payload.channel) throw new Error('Die angebotene Version passt nicht zum Kanal des Update-Manifests.')
  if (expectedVersion !== null && payload.latestVersion !== expectedVersion) throw new Error('Das Update-Manifest gehört zu einem anderen Release.')
  const updateAvailable = compareVersions(payload.latestVersion, currentVersion) > 0
  if (typeof payload.mandatory !== 'boolean') throw new Error('Der Update-Status im Manifest ist widersprüchlich.')
  // A GitHub release manifest is one file for every install. It names the
  // release, and this client decides whether that release is newer. A manifest
  // that still names currentVersion is the older per-request shape and must
  // match this install.
  if (payload.currentVersion != null || payload.updateAvailable != null) {
    if (payload.currentVersion !== currentVersion) throw new Error('Das Update-Manifest gehört zu einer anderen installierten Version.')
    if (payload.updateAvailable !== updateAvailable) throw new Error('Der Update-Status im Manifest ist widersprüchlich.')
  }
  if (typeof payload.publishedAt !== 'string' || !Number.isFinite(Date.parse(payload.publishedAt))) throw new Error('Das Veröffentlichungsdatum ist ungültig.')
  if (!Array.isArray(payload.releaseNotes) || payload.releaseNotes.length > 20 || payload.releaseNotes.some((note) => typeof note !== 'string' || note.length > 4000)) {
    throw new Error('Die Release Notes sind ungültig.')
  }
  if (!isPlainObject(payload.packages)) throw new Error('Das Update enthält keine Pakete.')
  const packages = Object.fromEntries(Object.keys(platformConfig.packages).map((kind) => [
    kind,
    validatePackage(payload.packages[kind], payload.latestVersion, kind, platformConfig),
  ]))
  const delta = validateDelta(payload.delta, payload, platformConfig, packages)
  if (payload.websiteUrl !== `${PRODUCT_ORIGIN}/`) throw new Error('Die Website-Adresse im Update-Manifest ist ungültig.')

  return {
    schemaVersion: 1,
    channel: payload.channel,
    currentVersion,
    latestVersion: payload.latestVersion,
    updateAvailable,
    mandatory: payload.mandatory,
    publishedAt: payload.publishedAt,
    releaseNotes: [...payload.releaseNotes],
    packages,
    delta,
    websiteUrl: payload.websiteUrl,
  }
}

const sha256File = async (filePath) => {
  const hash = crypto.createHash('sha256')
  await pipeline(fs.createReadStream(filePath), new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk)
      callback()
    },
  }))
  return hash.digest('hex')
}

const safeErrorMessage = (error) => {
  if (error?.diagnosis?.message) return String(error.diagnosis.message).slice(0, 900)
  if (error?.name === 'AbortError') return 'Die Update-Verbindung hat zu lange nicht geantwortet.'
  const message = typeof error?.message === 'string' ? error.message : 'Unbekannter Updatefehler.'
  return Object.values(PLATFORM_RELEASES).reduce((value, config) => value.replaceAll(config.api, 'Update-Server'), message).slice(0, 900)
}

const hostOf = (value) => {
  try {
    return new URL(String(value)).host || null
  } catch {
    return null
  }
}

const isPrivateIpv4 = (address) => {
  const parts = address.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false
  const [first, second] = parts
  return first === 10 || first === 127 || first === 0 || first >= 224
    || (first === 192 && second === 168)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 169 && second === 254)
    || (first === 100 && second >= 64 && second <= 127)
}

const isPrivateAddress = (address) => {
  if (typeof address !== 'string' || !address) return false
  const value = address.trim().toLowerCase().replace(/^\[|\]$/gu, '').split('%', 1)[0]
  const dottedMapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(value)
  if (dottedMapped) return isPrivateIpv4(dottedMapped[1])
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(value)
  if (hexMapped) {
    const high = Number.parseInt(hexMapped[1], 16)
    const low = Number.parseInt(hexMapped[2], 16)
    return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
  }
  if (value.includes(':')) {
    if (value === '::' || value === '::1') return true
    const first = Number.parseInt(value.split(':', 1)[0] || '0', 16)
    if (!Number.isInteger(first)) return true
    // 2000::/3 is global unicast. Loopback, ULA, link-local and multicast are not the update host.
    return !(first >= 0x2000 && first <= 0x3fff)
  }
  return isPrivateIpv4(value)
}

const nodeErrorCode = (error) => {
  if (!error || typeof error !== 'object') return ''
  const code = error.code || error.cause?.code || error.cause?.errno || ''
  return String(code || (error.name === 'AbortError' ? 'AbortError' : ''))
}

// A dropped GitHub connection is resumed from the partial file. A checksum
// failure, a filter page, and an explicit stop are not tried again.
const isRetryableTransferError = (error, { idleStall = false } = {}) => {
  if (idleStall) return true
  if (error?.diagnosis) return false
  let current = error
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (current.name === 'AbortError' || current.code === 'AbortError') return false
    const code = typeof current.code === 'string' ? current.code : ''
    if (RETRYABLE_TRANSFER_CODES.has(code)) return true
    const message = String(current.message || '')
    if (/ECONNRESET|socket hang up|premature close|other side closed|UND_ERR_|ERR_STREAM_PREMATURE_CLOSE|terminated/iu.test(message)) return true
    current = current.cause
  }
  return false
}

const extractHtmlTitle = (text) => {
  const match = /<title[^>]*>([^<]{1,180})<\/title>/iu.exec(String(text || ''))
  if (!match) return null
  const title = match[1].replace(/\s+/gu, ' ').trim()
  return title ? title.slice(0, 120) : null
}

const looksLikeHtml = (contentType, bodyText) => {
  if (String(contentType || '').toLowerCase().includes('text/html')) return true
  return /^\s*</u.test(String(bodyText || ''))
}

const lookupHost = async (hostname) => {
  if (!hostname) return null
  try {
    const dns = require('node:dns').promises
    const result = await Promise.race([
      dns.lookup(hostname),
      new Promise((_, reject) => { setTimeout(() => reject(new Error('dns-timeout')), 2500) }),
    ])
    return result?.address || null
  } catch {
    return null
  }
}

const readFailureBody = async (response, limit = 8192) => {
  if (!response) return ''
  try {
    const clone = response.clone()
    const reader = clone.body?.getReader?.()
    if (!reader) {
      const text = await clone.text()
      return String(text || '').slice(0, limit)
    }
    const chunks = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done || !value) break
      chunks.push(Buffer.from(value))
      size += value.length
      if (size >= limit) break
    }
    reader.cancel().catch(() => {})
    return Buffer.concat(chunks).subarray(0, limit).toString('utf8')
  } catch {
    return ''
  }
}

const EXPECTED_UPDATE_HOSTS = new Set([new URL(PRODUCT_ORIGIN).hostname, ...ALLOWED_UPDATE_HOSTS])

const isGithubRateLimit = (host, status, response, bodyText) => {
  if (!/^(?:api\.)?github\.com$/u.test(host) || (status !== 403 && status !== 429)) return false
  const header = (name) => String(response?.headers?.get?.(name) ?? '').trim()
  return header('x-ratelimit-remaining') === '0' || header('retry-after') !== '' || status === 429
    || /rate limit|abuse detection|secondary rate/iu.test(String(bodyText || '').slice(0, 2048))
}

const diagnoseUpdateFailure = ({
  phase = 'download',
  url = PRODUCT_ORIGIN,
  error = null,
  response = null,
  bodyText = '',
  resolvedAddress = null,
  offline = false,
} = {}) => {
  const host = hostOf(url) || 'fanotes.fasrv.ch'
  const status = Number.isInteger(response?.status) && response.status > 0 ? response.status : null
  const locationHeader = response?.headers?.get?.('location') || null
  const locationHost = locationHeader ? hostOf(locationHeader) : null
  const contentType = String(response?.headers?.get?.('content-type') || '').split(';')[0].trim()
  const pageTitle = extractHtmlTitle(bodyText)
  const code = nodeErrorCode(error)
  const combined = `${code} ${error?.message || ''} ${error?.cause?.message || ''}`
  const phaseLabel = phase === 'check' ? 'Die Updateprüfung' : 'Der Update-Download'
  let kind = 'unknown'
  let summary = 'Update fehlgeschlagen'
  let message = safeErrorMessage(error)

  if (!status && /^(ENOSPC|EDQUOT|EFBIG)$/u.test(code)) {
    // The file system refused the write: no network cause, and the raw Node message is English.
    kind = 'disk-full'
    summary = 'Speicher voll'
    message = phase === 'check'
      ? 'Auf dem Laufwerk ist nicht genug freier Speicherplatz. Gib Speicherplatz frei und versuche es erneut.'
      : 'Das Update konnte nicht gespeichert werden, weil auf dem Laufwerk nicht genug freier Speicherplatz ist. Gib Speicherplatz frei und versuche es erneut.'
  } else if (status >= 300 && status < 400) {
    kind = 'redirect'
    summary = 'Umleitung (Anmeldeseite / Filter)'
    message = `${phaseLabel} von ${host} wurde mit HTTP ${status} umgeleitet${locationHost ? ` nach ${locationHost}` : ''}${pageTitle ? ` („${pageTitle}“)` : ''}. So blockiert oft ein Schul-WLAN oder eine Anmeldeseite den Update-Server.`
  } else if (status === 401 || status === 407) {
    kind = 'http-filter'
    summary = `HTTP ${status} (Proxy-Anmeldung)`
    message = `${phaseLabel} von ${host} verlangt eine Proxy-Anmeldung (HTTP ${status}). Das Schulnetz lässt den Download erst nach der Anmeldung am Proxy durch.`
  } else if (isGithubRateLimit(host, status, response, bodyText)) {
    // GitHub answers 403/429 when the API quota is used up. That is no network filter and is retried later.
    kind = 'rate-limit'
    summary = `HTTP ${status} (GitHub-Limit)`
    message = 'GitHub hat zu viele Anfragen gemeldet. FaNotes versucht es später erneut.'
  } else if (status === 403 || status === 451 || status === 406) {
    // Only blame a filter when the answer looks like one: an HTML block page, a legal block (451)
    // or a host that is not one of the update hosts. A bare 403 from a known host is just a rejection.
    const filterEvidence = status === 451 || Boolean(pageTitle) || looksLikeHtml(contentType, bodyText) || !EXPECTED_UPDATE_HOSTS.has(host)
    kind = filterEvidence ? 'http-filter' : 'http'
    summary = filterEvidence ? `HTTP ${status} (Inhaltsfilter)` : `HTTP ${status}`
    message = `${phaseLabel} von ${host} wurde mit HTTP ${status} abgewiesen${pageTitle ? ` („${pageTitle}“)` : ''}.${filterEvidence ? ` Ein Schul- oder Netzfilter blockiert ${host}.` : ''}`
  } else if (status && status !== 200 && status !== 206) {
    if (looksLikeHtml(contentType, bodyText)) {
      kind = 'captive-portal'
      summary = pageTitle ? `Filterseite „${pageTitle}“` : 'Filter- oder Anmeldeseite'
      message = `${phaseLabel} von ${host} lieferte HTTP ${status} als HTML-Seite${pageTitle ? ` „${pageTitle}“` : ''}. Das Schul-WLAN hat die Updatedatei durch eine Sperr- oder Anmeldeseite ersetzt.`
    } else {
      kind = 'http'
      summary = `HTTP ${status}`
      message = `${phaseLabel} von ${host} endete mit HTTP ${status}.`
    }
  } else if (looksLikeHtml(contentType, bodyText) && bodyText) {
    kind = 'captive-portal'
    summary = pageTitle ? `Filterseite „${pageTitle}“` : 'Filter- oder Anmeldeseite'
    message = `Statt der Update-Datei von ${host} kam eine HTML-Seite${pageTitle ? ` „${pageTitle}“` : ''}. Ein Schul-WLAN oder Filter hat die Antwort ersetzt.`
  } else if (/CERT|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS|ERR_CERT|UNABLE_TO_GET_ISSUER/iu.test(combined)) {
    kind = 'tls-intercept'
    summary = 'HTTPS-Proxy / TLS-Prüfung'
    message = `Die HTTPS-Verbindung zu ${host} scheiterte (${code || 'Zertifikatfehler'}). Ein Schul-Proxy prüft den Datenverkehr und tauscht das Zertifikat — FaNotes bricht das zum Schutz ab.`
  } else if (offline && !response && (/ENOTFOUND|EAI_AGAIN|ENODATA|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|TIMEOUT/iu.test(code) || error?.name === 'AbortError' || /fetch failed/iu.test(String(error?.message)))) {
    // The device is simply offline: do not blame a school network.
    kind = 'offline'
    summary = 'Keine Internetverbindung'
    message = 'Keine Internetverbindung. FaNotes prüft später automatisch erneut auf Updates.'
  } else if (resolvedAddress && isPrivateAddress(resolvedAddress)) {
    kind = 'dns-hijack'
    summary = 'DNS zeigt ins Schulnetz'
    message = `${host} zeigt auf ${resolvedAddress} (lokales Netz) statt auf den FaNotes-Server. Das Schul-WLAN fängt den Namen ab.`
  } else if (/ENOTFOUND|EAI_AGAIN|ENODATA|ERR_NAME_NOT_RESOLVED/iu.test(code)) {
    kind = 'dns'
    summary = 'DNS blockiert'
    message = `Der Name ${host} ließ sich nicht auflösen (${code || 'DNS'}). Das Schul-WLAN filtert oder unterdrückt die Namensauflösung für den Update-Server.`
  } else if (/ECONNREFUSED|ECONNRESET|EPIPE|ERR_CONNECTION|EHOSTUNREACH|ENETUNREACH/iu.test(code)) {
    kind = 'connection'
    summary = 'Verbindung unterbrochen'
    message = `Die Verbindung zu ${host} wurde abgebrochen (${code}). Eine Firewall oder ein Filter des Schulnetzes lässt den Update-Server nicht durch.`
  } else if (error?.name === 'AbortError' || /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|TIMEOUT/iu.test(code)) {
    kind = 'timeout'
    summary = 'Zeitüberschreitung'
    message = `${phaseLabel} von ${host} hat nicht geantwortet. Das Schulnetz kann große Downloads oder unbekannte Ziele still verwerfen.`
  }

  return {
    kind,
    summary,
    message: String(message).slice(0, 900),
    phase,
    host,
    url: String(url || '').slice(0, 240),
    status,
    locationHost,
    pageTitle,
    contentType: contentType.slice(0, 80),
    code: code ? code.slice(0, 80) : null,
    resolvedAddress,
  }
}

const publicUpdateBlock = (diagnosis) => {
  if (!diagnosis) return null
  return {
    kind: diagnosis.kind,
    summary: diagnosis.summary,
    host: diagnosis.host,
    status: diagnosis.status,
    locationHost: diagnosis.locationHost,
    pageTitle: diagnosis.pageTitle,
    code: diagnosis.code,
    resolvedAddress: diagnosis.resolvedAddress,
  }
}

const attachDiagnosis = (error, diagnosis) => {
  if (error && typeof error === 'object') error.diagnosis = diagnosis
  return error
}

const atomicJsonWrite = async (target, value) => {
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  await fsp.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fsp.rename(temporary, target)
}

function shouldReplaceManagedDesktopFile(existing) {
  if (typeof existing !== 'string' || !existing.trim()) return true
  return existing.includes('X-FaNotes-Managed=true')
}

function waitForChildSpawn(child) {
  return new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
}

const desktopEscape = (value) => {
  if (/[\0\r\n]/u.test(value)) throw new Error('Der Installationspfad kann nicht sicher in einen Desktop-Launcher geschrieben werden.')
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('`', '\\`').replaceAll('$', '\\$')
}

/** Plain-language reason for a rolled-back install (the helper writes a short code). */
const describeInstallFailure = (reason) => {
  switch (reason) {
    case 'self-test-failed': return 'Die neue Version ließ sich nicht starten.'
    case 'installed-self-test-failed': return 'Die neue Version ist installiert, hat den Start-Test aber nicht bestanden. Die bisherige Version konnte nicht wiederhergestellt werden.'
    case 'checksum': case 'staged-missing': return 'Die heruntergeladene Datei war beschädigt oder fehlte.'
    case 'replace-failed': case 'symlink': case 'backup-failed': return 'Die Programmdatei konnte nicht ersetzt werden.'
    case 'copy-failed': case 'install-dir': return 'Die Update-Datei konnte nicht neben die installierte Version geschrieben werden (Speicherplatz oder Schreibrechte). Die bisherige Version bleibt erhalten.'
    case 'app-did-not-quit': return 'FaNotes wurde nicht rechtzeitig beendet. Das Update wurde nicht installiert.'
    case 'installer-failed': case 'helper-failed': return 'Der Installationshelfer ist fehlgeschlagen.'
    case 'helper-did-not-start': return 'Der Installationshelfer ist nicht gestartet.'
    case 'install-incomplete': return 'Die Installation wurde nicht abgeschlossen.'
    default: return 'Die Installation ist fehlgeschlagen.'
  }
}

/** Failures where the new version never ran: nothing was rolled back. */
const INSTALL_NOT_COMPLETED_REASONS = new Set(['helper-did-not-start', 'install-incomplete'])

const readSmallJson = async (filePath) => {
  try {
    const info = await fsp.lstat(filePath)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return null
    const value = JSON.parse((await fsp.readFile(filePath, 'utf8')).replace(/^\uFEFF/u, ''))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/** Output and exit of a short-lived child, with a time limit. */
const runToExit = (child, timeoutMs) => new Promise((resolve) => {
  let stdout = ''
  let stderr = ''
  let settled = false
  const finish = (result) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    resolve({ ...result, stdout, stderr })
  }
  const timer = setTimeout(() => {
    try { child.kill() } catch { /* already gone */ }
    finish({ code: null, timedOut: true })
  }, timeoutMs)
  child.stdout?.on('data', (chunk) => { if (stdout.length < 4096) stdout += chunk })
  child.stderr?.on('data', (chunk) => { if (stderr.length < 4096) stderr += chunk })
  child.once('error', (error) => finish({ code: null, error }))
  child.once('close', (code) => finish({ code }))
})

function createUpdateManager({
  app,
  getWindow,
  getSettings,
  logger = console,
  fetchImpl = createProxyAwareFetch(),
  isOnline = defaultIsOnline,
  forceSupported = false,
  platform = process.platform,
  resourcesPath = process.resourcesPath,
  appImagePath = process.env.APPIMAGE,
  publicKeyPemOverride = null,
  // For the opt-in diagnostics: ('downloaded' | 'installed' | 'failed', reason code). Counted there, never stored here.
  onOutcome = () => {},
  expectedKeyId = EXPECTED_KEY_ID,
  // electron-builder's portable launcher names the .exe it was started from.
  portableExecutable = process.env.PORTABLE_EXECUTABLE_FILE,
  executablePath = process.execPath,
  spawnImpl = spawn,
  // The switches this process was started with; repeated when relaunching.
  launchArgv = process.argv,
  // The helper waits for this process to exit before it touches any file.
  helperParentPid = process.pid,
  updaterRoot: updaterRootOverride = null,
  locks: providedLocks = null,
  // How long the app waits for the helper's started marker before it stays open.
  helperStartTimeoutMs = HELPER_START_TIMEOUT_MS,
  isAlive = isPidAlive,
}) {
  const isOffline = () => { try { return isOnline() === false } catch { return false } }
  const currentVersion = app.getVersion()
  const relaunchArgs = collectRelaunchArgs(launchArgv)
  const platformConfig = PLATFORM_RELEASES[platform] ?? null
  const supported = Boolean(platformConfig && (app.isPackaged || forceSupported || process.env.FANOTES_UPDATER_ALLOW_DEV === '1'))
  const windowsPortable = platform === 'win32' && typeof portableExecutable === 'string' && path.isAbsolute(portableExecutable)
  // A portable .exe is replaced by the signed portable package. Running the
  // NSIS installer from it would create a second, installed copy and leave
  // the portable file old, so every later start would find the same update.
  const primaryPackage = windowsPortable ? 'portable' : platformConfig?.primaryPackage
  const fullInstallationKind = windowsPortable
    ? 'windows-portable'
    : platform === 'linux' && appImagePath ? 'appimage' : (platformConfig?.installationKind ?? 'managed-appimage')
  const updaterRoot = updaterRootOverride ?? path.join(app.getPath('userData'), 'updates')
  const persistentStatePath = path.join(updaterRoot, 'state.json')
  const installResultPath = path.join(updaterRoot, INSTALL_RESULT_FILE)
  const helperStartedPath = path.join(updaterRoot, HELPER_STARTED_FILE)
  const installAttemptPath = path.join(updaterRoot, INSTALL_ATTEMPT_FILE)
  const releaseCachePath = path.join(updaterRoot, RELEASE_CACHE_FILE)
  // The same liveness check as the rest of the manager (tests inject one; on Windows a made-up pid can match a live process).
  const locks = providedLocks ?? createUpdateLocks(updaterRoot, { alive: isAlive })
  const publicKeyPath = path.join(__dirname, 'update-public-key.pem')
  const publicKeyPem = publicKeyPemOverride ?? fs.readFileSync(publicKeyPath, 'utf8')
  let manifest = null
  let downloadedPath = null
  let downloadedDelta = null
  let checkPromise = null
  let checkChannel = null
  let activeCheckController = null
  let downloadPromise = null
  let intervalTimer = null
  let initialTimer = null
  let activeDownloadController = null
  let downloadCancelled = false
  let downloadTimedOut = false
  const highestSeenVersions = { stable: null, beta: null, nightly: null }
  /** Survives restarts so a finished background download can install on next launch. */
  let pendingInstall = null
  let activeChannel = 'stable'
  let installPrepared = false
  let started = false
  let applyingLaunchInstall = false
  /** The version whose last install failed and was rolled back; never retried automatically. */
  let failedInstall = null
  /** The user asked for "install when FaNotes closes" for this session although the setting is off. */
  let installOnQuitRequested = false
  let retryTimer = null
  let retryCount = 0
  let releaseCache = null
  let state = {
    status: 'idle',
    supported,
    currentVersion,
    latestVersion: null,
    publishedAt: null,
    releaseNotes: [],
    downloadedBytes: 0,
    totalBytes: 0,
    progress: 0,
    error: null,
    block: null,
    checkedAt: null,
    installationKind: fullInstallationKind,
    /** Set once after an update was installed (by quit, launch or the background task). */
    justUpdated: null,
    /** The last install that failed and was rolled back; shown once so the user knows why the old version is back. */
    rolledBack: null,
    /** Set once when a full installer update was installed but failed its start self-test; the previous version could not be restored. */
    installedFault: null,
    /** Set once when the last install never completed (its helper did not start or ended without a result). */
    installNotCompleted: null,
    /** Which step failed when status is 'error', so the UI can offer the right retry. */
    failedPhase: null,
    background: null,
  }

  const settings = () => {
    const stored = getSettings()
    const channel = stored?.updateChannel
    return {
      autoCheckUpdates: stored?.autoCheckUpdates !== false,
      autoDownloadUpdates: stored?.autoDownloadUpdates !== false,
      // One switch: install a fully verified package when quitting or on the next launch.
      installUpdatesOnQuit: stored?.installUpdatesOnQuit !== false,
      backgroundUpdates: stored?.backgroundUpdates !== false,
      updateChannel: channel === 'beta' || channel === 'nightly' ? channel : 'stable',
    }
  }

  const snapshot = () => ({
    ...state,
    releaseNotes: [...state.releaseNotes],
    failedInstallVersion: failedInstall?.version ?? null,
    installOnQuitRequested,
    ...settings(),
  })

  const emit = (patch) => {
    state = { ...state, ...patch }
    if (state.status !== 'error') {
      state.failedPhase = null
      if (state.status === 'up-to-date' || state.status === 'downloaded') retryCount = 0
    }
    const window = getWindow()
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(UPDATE_EVENT, snapshot())
    }
    return snapshot()
  }

  const persistState = async () => {
    await atomicJsonWrite(persistentStatePath, {
      schemaVersion: 3,
      highestSeenVersions,
      pendingInstall,
      failedInstall,
      updatedAt: new Date().toISOString(),
    })
  }

  const clearPendingInstall = async () => {
    if (!pendingInstall) return
    pendingInstall = null
    await persistState().catch(() => {})
  }

  const activateConfiguredChannel = () => {
    const requestedChannel = settings().updateChannel
    if (activeChannel === requestedChannel) return requestedChannel
    activeDownloadController?.abort()
    activeChannel = requestedChannel
    manifest = null
    downloadedPath = null
    downloadedDelta = null
    installPrepared = false
    emit({
      status: 'idle',
      latestVersion: null,
      publishedAt: null,
      releaseNotes: [],
      downloadedBytes: 0,
      totalBytes: 0,
      progress: 0,
      error: null,
      block: null,
      checkedAt: null,
      installationKind: fullInstallationKind,
    })
    return requestedChannel
  }

  const loadPersistentState = async () => {
    try {
      const raw = await fsp.readFile(persistentStatePath, 'utf8')
      if (Buffer.byteLength(raw, 'utf8') > 64 * 1024) return
      const parsed = JSON.parse(raw)
      // Re-reads (quit path) must see what the background run wrote meanwhile.
      pendingInstall = null
      failedInstall = null
      for (const channel of ['stable', 'beta', 'nightly']) {
        const candidate = parsed?.highestSeenVersions?.[channel]
        if (VERSION_PATTERN.test(candidate || '')) highestSeenVersions[channel] = candidate
      }
      // Migrate the single-channel state written by FaNotes 2.x.
      if (!highestSeenVersions.stable && VERSION_PATTERN.test(parsed?.highestSeenVersion || '')) {
        highestSeenVersions.stable = parsed.highestSeenVersion
      }
      const pending = parsed?.pendingInstall
      if (
        pending &&
        typeof pending === 'object' &&
        VERSION_PATTERN.test(pending.version || '') &&
        (pending.channel === 'stable' || pending.channel === 'beta' || pending.channel === 'nightly') &&
        typeof pending.fileName === 'string' &&
        pending.fileName.length > 0 &&
        pending.fileName.length < 240 &&
        !pending.fileName.includes('/') &&
        !pending.fileName.includes('\\') &&
        SHA256_PATTERN.test(pending.sha256 || '') &&
        Number.isSafeInteger(pending.sizeBytes) &&
        pending.sizeBytes >= MIN_PACKAGE_BYTES &&
        pending.sizeBytes <= MAX_PACKAGE_BYTES
      ) {
        pendingInstall = {
          channel: pending.channel,
          version: pending.version,
          fileName: pending.fileName,
          sha256: pending.sha256,
          sizeBytes: pending.sizeBytes,
          usedDelta: Boolean(pending.usedDelta),
          preparedAt: typeof pending.preparedAt === 'string' ? pending.preparedAt : null,
        }
      }
      const failed = parsed?.failedInstall
      if (failed && typeof failed === 'object' && VERSION_PATTERN.test(failed.version || '')) {
        failedInstall = {
          version: failed.version,
          reason: typeof failed.reason === 'string' ? failed.reason.slice(0, 40) : 'unknown',
          at: typeof failed.at === 'string' ? failed.at.slice(0, 40) : null,
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') logger.warn('FaNotes-Updaterstatus konnte nicht gelesen werden:', error?.message ?? error)
    }
  }

  /**
   * install-result.json is written by the install helpers. A success for this
   * version becomes the one-time "updated" note; a failure blocks that version
   * from automatic retries, so a broken release cannot loop install, crash,
   * roll back on every start. Only the app consumes the file (the note is for
   * the next start); the background run just learns about failures.
   */
  const reportOutcome = (outcome, reason) => { try { onOutcome(outcome, reason) } catch { /* counting never disturbs an update */ } }

  const readInstallResult = async ({ consume }) => {
    let raw
    try {
      const info = await fsp.lstat(installResultPath)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) {
        await fsp.rm(installResultPath, { force: true }).catch(() => {})
        return
      }
      raw = await fsp.readFile(installResultPath, 'utf8')
    } catch {
      return
    }
    let result = null
    try {
      result = JSON.parse(raw.replace(/^\uFEFF/u, ''))
    } catch {
      result = null
    }
    if (consume || !result) await fsp.rm(installResultPath, { force: true }).catch(() => {})
    if (!isPlainObject(result) || !VERSION_PATTERN.test(result.version || '')) return
    const at = typeof result.at === 'string' && Number.isFinite(Date.parse(result.at)) ? result.at : null
    if (consume) {
      if (result.ok === true) { if (result.version === currentVersion) reportOutcome('installed') }
      else if (result.ok === false && (result.version !== currentVersion || result.reason === 'installed-self-test-failed')) reportOutcome('failed', String(result.reason || 'unknown'))
    }
    if (result.ok === true && result.version === currentVersion) {
      if (consume) {
        state = {
          ...state,
          justUpdated: {
            from: VERSION_PATTERN.test(result.fromVersion || '') ? result.fromVersion : null,
            to: currentVersion,
            at,
          },
        }
      }
      if (failedInstall?.version === currentVersion) failedInstall = null
      if (pendingInstall && compareVersions(pendingInstall.version, currentVersion) <= 0) pendingInstall = null
      await persistState().catch(() => {})
    } else if (result.ok === false && result.reason === 'installed-self-test-failed') {
      // The new files are on disk (this may even be the running version), so
      // nothing was rolled back. Surface it once and never retry it.
      failedInstall = { version: result.version, reason: 'installed-self-test-failed', at }
      if (consume) state = { ...state, installedFault: { version: result.version, reason: 'installed-self-test-failed', message: describeInstallFailure('installed-self-test-failed'), at } }
      if (pendingInstall?.version === result.version) pendingInstall = null
      await persistState().catch(() => {})
    } else if (result.ok === false && result.version !== currentVersion) {
      failedInstall = { version: result.version, reason: String(result.reason || 'unknown').slice(0, 40), at }
      if (consume) state = { ...state, rolledBack: { version: result.version, reason: failedInstall.reason, message: describeInstallFailure(failedInstall.reason), at } }
      if (pendingInstall?.version === result.version) pendingInstall = null
      await fsp.rm(path.join(updaterRoot, result.version), { recursive: true, force: true }).catch(() => {})
      await persistState().catch(() => {})
    }
  }

  /**
   * install-attempt.json is written before a helper starts. Still present for
   * a newer version on the next start, with no helper holding install.lock,
   * it means the attempt ended without installing (the helper died silently,
   * the install was interrupted, or it reported success but this is still the
   * old version). That version is then treated like a failed install: no
   * automatic retry, so FaNotes never quits for the same install twice.
   */
  const evaluateInstallAttempt = async ({ consume }) => {
    const attempt = await readSmallJson(installAttemptPath)
    if (!attempt || !VERSION_PATTERN.test(attempt.version || '') || compareVersions(attempt.version, currentVersion) <= 0) {
      await fsp.rm(installAttemptPath, { force: true }).catch(() => {})
      return
    }
    if (locks.installHolder()) return
    const at = typeof attempt.at === 'string' && Number.isFinite(Date.parse(attempt.at)) ? attempt.at : null
    if (failedInstall?.version !== attempt.version) {
      failedInstall = { version: attempt.version, reason: 'install-incomplete', at }
      if (pendingInstall?.version === attempt.version) pendingInstall = null
      logger.warn(`Die Installation von FaNotes ${attempt.version} wurde nicht abgeschlossen; sie wird nicht automatisch wiederholt.`)
      await persistState().catch(() => {})
    }
    // The background run records the failure; the app shows it once and clears the attempt.
    if (!consume) return
    if (INSTALL_NOT_COMPLETED_REASONS.has(failedInstall.reason)) {
      reportOutcome('failed', failedInstall.reason)
      state = { ...state, installNotCompleted: { version: attempt.version, reason: failedInstall.reason, message: describeInstallFailure(failedInstall.reason), at } }
    }
    await fsp.rm(installAttemptPath, { force: true }).catch(() => {})
  }

  /** Staged files of installed, older or failed versions only cost disk. */
  const removeObsoleteStagedReleases = async () => {
    if (locks.installHolder()) return
    const entries = await fsp.readdir(updaterRoot, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || !VERSION_PATTERN.test(entry.name)) continue
      if (compareVersions(entry.name, currentVersion) <= 0 || entry.name === failedInstall?.version) {
        await fsp.rm(path.join(updaterRoot, entry.name), { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  const loadReleaseCache = async () => {
    if (releaseCache) return releaseCache
    releaseCache = { schemaVersion: 1, entries: {} }
    try {
      const raw = await fsp.readFile(releaseCachePath, 'utf8')
      if (Buffer.byteLength(raw, 'utf8') > 512 * 1024) return releaseCache
      const parsed = JSON.parse(raw)
      if (isPlainObject(parsed?.entries)) {
        for (const [url, entry] of Object.entries(parsed.entries)) {
          if (typeof entry?.etag === 'string' && entry.etag.length <= 200 && Array.isArray(entry.releases)) {
            releaseCache.entries[url] = { etag: entry.etag, releases: reduceReleaseList(entry.releases) }
          }
        }
      }
    } catch {
      // A missing or damaged cache only costs one full release-list download.
    }
    return releaseCache
  }

  /**
   * The release list with If-None-Match. GitHub answers an unchanged list with
   * 304, which carries no body and does not count against the API rate limit.
   * Only the fields the release picker reads are cached; the signed manifest
   * is still downloaded and verified on every check.
   */
  const fetchReleaseList = async (url, headers, signal) => {
    const cache = await loadReleaseCache()
    const cached = cache.entries[url]
    const response = await fetchGithub(url, {
      headers: cached ? { ...headers, 'If-None-Match': cached.etag } : headers,
      signal,
    })
    if (response.status === 304 && cached) {
      await response.body?.cancel?.().catch(() => {})
      return cached.releases
    }
    const listed = await readJsonResponse(response, url, 'GitHub hat keine gültige Release-Liste geliefert.', MAX_RELEASE_LIST_BYTES)
    const releases = reduceReleaseList(Array.isArray(listed) ? listed : [listed])
    const etag = response.headers.get('etag')
    if (etag && etag.length <= 200) cache.entries[url] = { etag, releases }
    else delete cache.entries[url]
    await atomicJsonWrite(releaseCachePath, cache).catch(() => {})
    return releases
  }

  /** The release list from our own server (one cached GitHub lookup for everybody). Never follows redirects. */
  const fetchReleaseFeed = async (headers, signal) => {
    const response = await fetchImpl(RELEASE_FEED_URL, { headers: { ...headers, Accept: 'application/json' }, signal, redirect: 'manual' })
    const feed = await readJsonResponse(response, RELEASE_FEED_URL, 'Der Update-Server hat keine gültige Release-Liste geliefert.', MAX_RELEASE_LIST_BYTES)
    return parseReleaseFeed(feed)
  }

  const rememberHighestVersion = async (channel, version) => {
    const previous = highestSeenVersions[channel]
    if (previous && compareVersions(version, previous) <= 0) return
    highestSeenVersions[channel] = version
    await persistState()
  }

  const rememberPendingInstall = async ({ version, fileName, sha256, sizeBytes, usedDelta }) => {
    pendingInstall = {
      channel: activeChannel,
      version,
      fileName,
      sha256,
      sizeBytes,
      usedDelta: Boolean(usedDelta),
      preparedAt: new Date().toISOString(),
    }
    await persistState()
  }

  /**
   * Reuses a previously verified package under userData/updates so the next
   * launch can install without re-downloading and without user interaction.
   */
  const tryAdoptStagedUpdate = async (verified) => {
    if (!platformConfig || !verified?.updateAvailable) return null
    const packageInfo = verified.packages[primaryPackage]
    const candidates = []
    if (verified.delta?.target?.fileName) {
      candidates.push({
        info: verified.delta.target,
        usedDelta: true,
        installationKind: platform === 'win32' ? 'differential-windows' : 'differential-appimage',
      })
    }
    candidates.push({
      info: packageInfo,
      usedDelta: false,
      installationKind: fullInstallationKind,
    })
    const releaseDirectory = path.join(updaterRoot, verified.latestVersion)
    for (const candidate of candidates) {
      const targetPath = path.join(releaseDirectory, candidate.info.fileName)
      const existing = await fsp.lstat(targetPath).catch(() => null)
      if (!existing?.isFile() || existing.isSymbolicLink() || existing.size !== candidate.info.sizeBytes) continue
      if (await sha256File(targetPath) !== candidate.info.sha256) continue
      if (platform === 'linux') await fsp.chmod(targetPath, 0o700).catch(() => {})
      return {
        targetPath,
        usedDelta: candidate.usedDelta,
        transferBytes: pendingInstall?.version === verified.latestVersion && pendingInstall.usedDelta === candidate.usedDelta
          ? candidate.info.sizeBytes
          : candidate.info.sizeBytes,
        installationKind: candidate.installationKind,
        fileName: candidate.info.fileName,
        sha256: candidate.info.sha256,
        sizeBytes: candidate.info.sizeBytes,
      }
    }
    return null
  }

  const resolveDeltaSource = async (delta) => {
    const candidate = platform === 'linux'
      ? (typeof appImagePath === 'string' && path.isAbsolute(appImagePath) ? path.resolve(appImagePath) : null)
      : (typeof resourcesPath === 'string' && path.isAbsolute(resourcesPath) ? path.resolve(resourcesPath, 'app.asar') : null)
    if (!candidate) throw new Error('Diese FaNotes-Installation besitzt keine sichere lokale Basis für ein differentielles Update.')
    const info = await fsp.lstat(candidate).catch(() => null)
    if (!info?.isFile() || info.isSymbolicLink() || info.size !== delta.source.sizeBytes) {
      throw new Error('Die installierte FaNotes-Datei passt nicht zur Basis des differentiellen Updates.')
    }
    if (await sha256File(candidate) !== delta.source.sha256) {
      throw new Error('Die installierte FaNotes-Datei wurde verändert. Das differentielle Update wurde zum Schutz der Installation blockiert.')
    }
    return candidate
  }

  const logUpdateFailure = async (diagnosis) => {
    const line = [
      new Date().toISOString(),
      diagnosis.phase,
      diagnosis.kind,
      `host=${diagnosis.host}`,
      `status=${diagnosis.status ?? '-'}`,
      `location=${diagnosis.locationHost ?? '-'}`,
      `title=${JSON.stringify(diagnosis.pageTitle || '')}`,
      `code=${diagnosis.code ?? '-'}`,
      `address=${diagnosis.resolvedAddress ?? '-'}`,
      diagnosis.message,
    ].join(' ')
    logger.warn('FaNotes-Updatedownload fehlgeschlagen:', line)
    try {
      await fsp.mkdir(updaterRoot, { recursive: true, mode: 0o700 })
      const failureLog = path.join(updaterRoot, 'download-failures.log')
      // Background runs log here too; keep one rotated copy at most.
      await rotateInstallLog(failureLog)
      await fsp.appendFile(failureLog, `${line}\n`, { encoding: 'utf8' })
    } catch (logError) {
      logger.warn('FaNotes-Updateprotokoll konnte nicht geschrieben werden:', logError?.message ?? logError)
    }
  }

  const failUpdate = async (phase, url, error, extras = {}) => {
    let diagnosis = error?.diagnosis
    if (!diagnosis) {
      let resolvedAddress = extras.resolvedAddress ?? null
      const requestUrl = extras.url || url || error?.updateUrl || platformConfig?.api || GITHUB_API_RELEASES
      if (!resolvedAddress) {
        const host = hostOf(requestUrl)
        if (host) resolvedAddress = await lookupHost(host)
      }
      diagnosis = diagnoseUpdateFailure({
        phase,
        url: requestUrl,
        error,
        response: extras.response || null,
        bodyText: extras.bodyText || '',
        resolvedAddress,
        offline: isOffline(),
      })
    }
    await logUpdateFailure(diagnosis)
    return diagnosis
  }

  const fetchGithub = async (url, options, redirectsLeft = 4) => {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || !ALLOWED_UPDATE_HOSTS.has(parsed.host)) {
      throw new Error('Die Downloadadresse ist nicht vertrauenswürdig.')
    }
    const response = await fetchImpl(url, { ...options, redirect: 'manual' })
    if (response.status < 300 || response.status >= 400 || redirectsLeft <= 0) return response
    const location = response.headers.get('location')
    let next = null
    try {
      next = location ? new URL(location, parsed) : null
    } catch {
      next = null
    }
    if (!next || next.protocol !== 'https:' || !ALLOWED_UPDATE_HOSTS.has(next.host)) return response
    await response.body?.cancel?.().catch(() => {})
    return fetchGithub(next.href, options, redirectsLeft - 1)
  }

  const readJsonResponse = async (response, url, emptyMessage, maxBytes = MAX_MANIFEST_BYTES) => {
    if (response.status >= 300 && response.status < 400) {
      const bodyText = await readFailureBody(response)
      const diagnosis = diagnoseUpdateFailure({ phase: 'check', url, response, bodyText })
      throw attachDiagnosis(new Error(diagnosis.message), diagnosis)
    }
    const advertisedLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(advertisedLength) && advertisedLength > maxBytes) throw new Error('Das Update-Manifest ist unerwartet groß.')
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Das Update-Manifest ist unerwartet groß.')
    if (!response.ok) {
      const diagnosis = diagnoseUpdateFailure({ phase: 'check', url, response, bodyText: text })
      throw attachDiagnosis(new Error(diagnosis.message), diagnosis)
    }
    if (looksLikeHtml(response.headers.get('content-type'), text)) {
      const diagnosis = diagnoseUpdateFailure({ phase: 'check', url, response, bodyText: text })
      throw attachDiagnosis(new Error(diagnosis.message), diagnosis)
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(emptyMessage)
    }
  }

  const fetchManifest = async (channel) => {
    const controller = new AbortController()
    activeCheckController = controller
    const timeout = setTimeout(() => controller.abort(), 25_000)
    const listUrl = `${platformConfig.api}?per_page=100`
    const userAgent = `FaNotes/${currentVersion} ${platformConfig.userAgentPlatform} updater`
    try {
      if (!platformConfig) throw new Error('Automatische Updates werden auf dieser Plattform nicht unterstützt.')
      const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': userAgent,
        'X-GitHub-Api-Version': '2022-11-28',
      }
      // GitHub orders the index by publication time and /releases/latest is
      // whatever the release workflow marked "Latest", which can be an older
      // stable (a re-published old tag) or a prerelease-free stable that sits
      // behind a long prerelease list. Every channel therefore reads both the
      // list and /latest and picks the highest visible version; one of the two
      // failing never blocks an upgrade, only both failing does.
      const latestUrl = `${platformConfig.api}/latest`
      const releases = []
      let listError = null
      let anyListed = false
      let usedFeed = false
      try {
        releases.push(...await fetchReleaseFeed(headers, controller.signal))
        anyListed = true
        usedFeed = true
      } catch (error) {
        if (controller.signal.aborted) throw error
        // Server unreachable or its answer refused: ask GitHub directly, as older versions always do.
      }
      for (const url of anyListed ? [] : [listUrl, latestUrl]) {
        try {
          releases.push(...await fetchReleaseList(url, headers, controller.signal))
          anyListed = true
        } catch (error) {
          if (controller.signal.aborted) throw error
          listError ??= error
        }
      }
      if (!anyListed) throw listError
      let picked = pickUpdateRelease(releases, channel, platformConfig.manifestPlatform)
      if (usedFeed && (!picked || compareVersions(picked.tagVersion, currentVersion) < 0)) {
        // An empty or stale server feed must not freeze every client: when it offers nothing or only versions older
        // than this install, GitHub gets asked as well (a feed that lists the current version is trusted). GitHub failing here never turns a good feed answer into an error.
        for (const url of [listUrl, latestUrl]) {
          try {
            releases.push(...await fetchReleaseList(url, headers, controller.signal))
          } catch (error) {
            if (controller.signal.aborted) throw error
          }
        }
        picked = pickUpdateRelease(releases, channel, platformConfig.manifestPlatform)
      }
      if (!picked) throw new Error('GitHub bietet für diesen Update-Kanal kein FaNotes-Release an.')
      const manifestUrl = assertGithubReleaseUrl(picked.asset.browser_download_url, picked.tagVersion, picked.assetName, 'Die Manifest-Adresse')
      const manifestResponse = await fetchGithub(manifestUrl, {
        headers: { Accept: 'application/json', 'User-Agent': userAgent },
        signal: controller.signal,
      })
      const candidate = await readJsonResponse(manifestResponse, manifestUrl, 'GitHub hat kein gültiges JSON-Manifest geliefert.')
      const verified = verifyManifest(candidate, currentVersion, publicKeyPem, platform, expectedKeyId, picked.kind, picked.tagVersion)
      // A Windows delta rebuilds resources\app.asar; a portable build unpacks
      // that file into a temporary directory on every start.
      return windowsPortable ? { ...verified, delta: null } : verified
    } catch (error) {
      if (!error?.diagnosis) {
        const resolvedAddress = await lookupHost(hostOf(listUrl))
        error.updateUrl = listUrl
        attachDiagnosis(error, diagnoseUpdateFailure({
          phase: 'check',
          url: listUrl,
          error,
          resolvedAddress,
          offline: isOffline(),
        }))
      }
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }

  /**
   * A quiet check or download that failed (offline at start, Wi-Fi dropped, a
   * server hiccup) is tried again soon instead of waiting for the next
   * six-hour check: after 2, 10 and 30 minutes, then the normal schedule.
   */
  const scheduleRetry = (phase) => {
    if (!started || !supported || !settings().autoCheckUpdates || retryTimer || retryCount >= RETRY_DELAYS_MS.length) return
    const delay = RETRY_DELAYS_MS[retryCount]
    retryCount += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!started || state.status !== 'error') return
      void (phase === 'download' ? download() : check()).catch(() => {})
    }, delay)
    retryTimer.unref?.()
  }

  const check = ({ manual = false } = {}) => {
    if (checkPromise) {
      if (checkChannel === settings().updateChannel) return checkPromise
      // The channel changed while a check was running: abandon it and run a
      // fresh one for the new channel once it has settled.
      activeCheckController?.abort()
      return checkPromise.then(() => check({ manual }), () => check({ manual }))
    }
    checkChannel = settings().updateChannel
    checkPromise = (async () => {
      if (!supported) {
        const next = emit({
          status: 'error',
          error: 'Automatische Updates stehen auf dieser Plattform nur in einer installierten FaNotes-Desktopausgabe zur Verfügung.',
          checkedAt: new Date().toISOString(),
        })
        return next
      }
      const requestedChannel = activateConfiguredChannel()
      // The background run and the app share one updates directory. Whoever
      // holds the work lock checks and downloads; the other skips this round.
      if (!locks.acquireWork({ purpose: 'check' })) return snapshot()
      emit({ status: 'checking', error: null, block: null })
      try {
        const verified = await fetchManifest(requestedChannel)
        if (requestedChannel !== settings().updateChannel) return snapshot()
        const highestSeenVersion = highestSeenVersions[requestedChannel]
        if (highestSeenVersion && compareVersions(verified.latestVersion, highestSeenVersion) < 0) {
          throw new Error('Der Update-Server bietet eine ältere als die bereits bekannte Version an. Das Update wurde zum Schutz vor einem Rollback blockiert.')
        }
        await rememberHighestVersion(requestedChannel, verified.latestVersion)
        manifest = verified
        const checkedAt = new Date().toISOString()
        if (!verified.updateAvailable) {
          downloadedPath = null
          downloadedDelta = null
          await clearPendingInstall()
          return emit({
            status: 'up-to-date',
            latestVersion: verified.latestVersion,
            publishedAt: verified.publishedAt,
            releaseNotes: verified.releaseNotes,
            downloadedBytes: 0,
            totalBytes: 0,
            progress: 0,
            error: null,
            block: null,
            checkedAt,
          })
        }
        if (failedInstall?.version === verified.latestVersion) {
          // Offered again after its install was rolled back: wait for the next
          // release. A manual "install" in the settings still works.
          await clearPendingInstall()
          return emit({
            status: 'available',
            latestVersion: verified.latestVersion,
            publishedAt: verified.publishedAt,
            releaseNotes: verified.releaseNotes,
            downloadedBytes: 0,
            totalBytes: verified.delta?.sizeBytes ?? verified.packages[primaryPackage].sizeBytes,
            progress: 0,
            error: INSTALL_NOT_COMPLETED_REASONS.has(failedInstall.reason)
              ? `FaNotes ${verified.latestVersion} konnte nicht installiert werden. Die automatische Installation wartet auf die nächste Version.`
              : `FaNotes ${verified.latestVersion} ließ sich nicht starten und wurde zurückgesetzt. Die automatische Installation wartet auf die nächste Version.`,
            block: null,
            checkedAt,
          })
        }
        const staged = await tryAdoptStagedUpdate(verified)
        if (staged) {
          downloadedPath = staged.targetPath
          downloadedDelta = staged.usedDelta ? verified.delta : null
          await rememberPendingInstall({
            version: verified.latestVersion,
            fileName: staged.fileName,
            sha256: staged.sha256,
            sizeBytes: staged.sizeBytes,
            usedDelta: staged.usedDelta,
          })
          return emit({
            status: 'downloaded',
            latestVersion: verified.latestVersion,
            publishedAt: verified.publishedAt,
            releaseNotes: verified.releaseNotes,
            downloadedBytes: staged.transferBytes,
            totalBytes: staged.transferBytes,
            progress: 1,
            installationKind: staged.installationKind,
            error: null,
            block: null,
            checkedAt,
          })
        }
        if (
          pendingInstall &&
          pendingInstall.channel === requestedChannel &&
          pendingInstall.version === verified.latestVersion
        ) {
          // Staged file vanished or failed verification — drop the stale marker.
          await clearPendingInstall()
        }
        const next = emit({
          status: 'available',
          latestVersion: verified.latestVersion,
          publishedAt: verified.publishedAt,
          releaseNotes: verified.releaseNotes,
          downloadedBytes: 0,
          totalBytes: verified.delta?.sizeBytes ?? verified.packages[primaryPackage].sizeBytes,
          progress: 0,
          installationKind: verified.delta
            ? (platform === 'win32' ? 'differential-windows' : 'differential-appimage')
            : fullInstallationKind,
          error: null,
          block: null,
          checkedAt,
        })
        if (settings().autoDownloadUpdates) void download().catch(() => {})
        return next
      } catch (error) {
        // A check abandoned because the channel changed is not a failure.
        if (requestedChannel !== settings().updateChannel) return snapshot()
        const diagnosis = await failUpdate('check', platformConfig?.api, error)
        if (!manual) scheduleRetry('check')
        return emit({
          status: 'error',
          failedPhase: 'check',
          error: diagnosis.message,
          block: publicUpdateBlock(diagnosis),
          checkedAt: new Date().toISOString(),
        })
      } finally {
        locks.releaseWork()
      }
    })().finally(() => { checkPromise = null; checkChannel = null; activeCheckController = null })
    return checkPromise
  }

  const downloadTransfer = async (transferInfo, releaseDirectory, accept, allowFreshRetry = true) => {
    const finalPath = path.join(releaseDirectory, transferInfo.fileName)
    const partPath = `${finalPath}.part`
    const existing = await fsp.lstat(finalPath).catch(() => null)
    if (existing?.isFile() && !existing.isSymbolicLink() && existing.size === transferInfo.sizeBytes && await sha256File(finalPath) === transferInfo.sha256) return finalPath
    if (existing) await fsp.rm(finalPath, { force: true })

    const deadline = Date.now() + DOWNLOAD_TIMEOUT_MS
    const deadlineTimer = setTimeout(() => {
      downloadTimedOut = true
      activeDownloadController?.abort()
    }, DOWNLOAD_TIMEOUT_MS)
    deadlineTimer.unref?.()
    let attempts = 0
    let stalls = 0
    let lastError = null
    let finished = false
    let resumedAny = false
    try {
      while (attempts < MAX_DOWNLOAD_ATTEMPTS && !finished) {
        if (downloadCancelled) {
          const cancelError = new Error('Der Update-Download wurde abgebrochen.')
          cancelError.name = 'AbortError'
          throw cancelError
        }
        if (downloadTimedOut || Date.now() >= deadline) {
          throw lastError || Object.assign(new Error('Der Update-Download hat das Zeitlimit überschritten.'), { code: 'ETIMEDOUT' })
        }
        attempts += 1
        let offset = 0
        const partial = await fsp.lstat(partPath).catch(() => null)
        if (partial?.isFile() && !partial.isSymbolicLink()) {
          if (partial.size === transferInfo.sizeBytes) {
            finished = true
            break
          }
          if (partial.size > 0 && partial.size < transferInfo.sizeBytes) {
            offset = partial.size
            resumedAny = true
          }
          else await fsp.rm(partPath, { force: true })
        } else if (partial) {
          await fsp.rm(partPath, { force: true })
        }
        emit({ status: 'downloading', downloadedBytes: offset, totalBytes: transferInfo.sizeBytes, progress: offset / transferInfo.sizeBytes, error: null, block: null })

        const controller = new AbortController()
        activeDownloadController = controller
        let idleStall = false
        let lastByteAt = Date.now()
        const idleTimer = setInterval(() => {
          if (Date.now() - lastByteAt < DOWNLOAD_IDLE_MS) return
          idleStall = true
          controller.abort()
        }, 1000)
        idleTimer.unref?.()
        const sizeBefore = offset
        let openResponse = null
        try {
          const response = await fetchGithub(transferInfo.url, {
            headers: {
              Accept: accept,
              'User-Agent': `FaNotes/${currentVersion} ${platformConfig.userAgentPlatform} updater`,
              ...(offset ? { Range: `bytes=${offset}-` } : {}),
            },
            signal: controller.signal,
          })
          openResponse = response
          const rejectDownloadResponse = async (reasonStatus) => {
            const bodyText = await readFailureBody(response)
            const diagnosis = diagnoseUpdateFailure({
              phase: 'download',
              url: transferInfo.url,
              response,
              bodyText,
              error: new Error(`Der Update-Download antwortet mit HTTP ${reasonStatus}.`),
            })
            throw attachDiagnosis(new Error(diagnosis.message), diagnosis)
          }
          if (response.status >= 300 && response.status < 400) await rejectDownloadResponse(response.status)
          if (offset && response.status !== 206) {
            if (response.status === 200) {
              offset = 0
              await fsp.rm(partPath, { force: true })
            } else {
              await rejectDownloadResponse(response.status)
            }
          } else if (!offset && response.status !== 200) {
            await rejectDownloadResponse(response.status)
          }
          const earlyType = response.headers.get('content-type') || ''
          if (looksLikeHtml(earlyType, '')) await rejectDownloadResponse(response.status)
          if (offset) {
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') || '')
            if (!range || Number(range[1]) !== offset || Number(range[3]) !== transferInfo.sizeBytes) throw new Error('Der Update-Server hat einen ungültigen Fortsetzungsbereich geliefert.')
          }
          const advertisedLength = Number(response.headers.get('content-length'))
          const expectedResponseBytes = transferInfo.sizeBytes - offset
          if (Number.isFinite(advertisedLength) && advertisedLength !== expectedResponseBytes) throw new Error('Der Update-Server hat eine unerwartete Downloadgröße angekündigt.')
          if (!response.body) throw new Error('Der Update-Server hat keine Datei geliefert.')
          let downloaded = offset
          let lastProgressAt = 0
          const progressStream = new Transform({
            transform(chunk, _encoding, callback) {
              lastByteAt = Date.now()
              downloaded += chunk.length
              if (downloaded > transferInfo.sizeBytes) {
                callback(new Error('Der Update-Download ist größer als angekündigt.'))
                return
              }
              const now = Date.now()
              if (now - lastProgressAt > 180 || downloaded === transferInfo.sizeBytes) {
                lastProgressAt = now
                emit({ downloadedBytes: downloaded, progress: downloaded / transferInfo.sizeBytes })
              }
              callback(null, chunk)
            },
          })
          await pipeline(
            Readable.fromWeb(response.body),
            progressStream,
            fs.createWriteStream(partPath, {
              flags: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW |
                (offset ? fs.constants.O_APPEND : fs.constants.O_TRUNC),
              mode: 0o600,
            }),
          )
          const written = await fsp.lstat(partPath).catch(() => null)
          if (!written?.isFile() || written.isSymbolicLink() || written.size !== transferInfo.sizeBytes) {
            throw Object.assign(new Error('Das Update wurde nicht vollständig heruntergeladen.'), { code: 'ERR_STREAM_PREMATURE_CLOSE' })
          }
          finished = true
        } catch (error) {
          await openResponse?.body?.cancel?.().catch(() => {})
          if (downloadCancelled || downloadTimedOut) throw error
          const written = await fsp.lstat(partPath).catch(() => null)
          const sizeNow = written?.isFile() && !written.isSymbolicLink() ? written.size : 0
          const grew = sizeNow > sizeBefore
          if (!isRetryableTransferError(error, { idleStall }) || attempts >= MAX_DOWNLOAD_ATTEMPTS) throw error
          if (!grew) {
            stalls += 1
            if (stalls >= MAX_ZERO_PROGRESS_STALLS) throw error
          } else stalls = 0
          lastError = error
          await new Promise((resolve) => { setTimeout(resolve, 50) })
        } finally {
          clearInterval(idleTimer)
          if (activeDownloadController === controller) activeDownloadController = null
        }
      }
    } finally {
      clearTimeout(deadlineTimer)
      activeDownloadController = null
    }
    if (!finished) throw lastError || new Error('Das Update wurde nicht vollständig heruntergeladen.')
    const info = await fsp.stat(partPath)
    if (!info.isFile() || info.size !== transferInfo.sizeBytes) throw new Error('Das Update wurde nicht vollständig heruntergeladen.')
    if (await sha256File(partPath) !== transferInfo.sha256) {
      await fsp.rm(partPath, { force: true })
      // A resumed partial file may itself have been damaged (earlier crash, full disk):
      // start over once before giving up, so the user does not have to press retry.
      if (resumedAny && allowFreshRetry && !downloadCancelled && !downloadTimedOut) return downloadTransfer(transferInfo, releaseDirectory, accept, false)
      throw new Error('Die SHA-256-Prüfung des Downloads ist fehlgeschlagen. Die Datei wurde verworfen.')
    }
    await fsp.rename(partPath, finalPath)
    return finalPath
  }

  const download = () => {
    if (downloadPromise) return downloadPromise
    downloadPromise = (async () => {
      downloadCancelled = false
      downloadTimedOut = false
      if (!manifest?.updateAvailable) {
        await check({ manual: true })
        if (!manifest?.updateAvailable) return snapshot()
      }
      const packageInfo = manifest.packages[primaryPackage]
      let delta = manifest.delta
      let deltaSource = null
      const releaseDirectory = path.join(updaterRoot, manifest.latestVersion)
      if (!locks.acquireWork({ purpose: 'download' })) return snapshot()
      try {
        await fsp.mkdir(releaseDirectory, { recursive: true, mode: 0o700 })

        try {
          const stageSelectedUpdate = async (selectedDelta, sourcePath) => {
            const transferInfo = selectedDelta ?? packageInfo
            const targetInfo = selectedDelta?.target ?? packageInfo
            const targetPath = path.join(releaseDirectory, targetInfo.fileName)
            emit({
              totalBytes: transferInfo.sizeBytes,
              installationKind: selectedDelta
                ? (platform === 'win32' ? 'differential-windows' : 'differential-appimage')
                : fullInstallationKind,
            })
            const existingTarget = await fsp.lstat(targetPath).catch(() => null)
            if (existingTarget?.isFile() && !existingTarget.isSymbolicLink() && existingTarget.size === targetInfo.sizeBytes && await sha256File(targetPath) === targetInfo.sha256) {
              if (platform === 'linux') await fsp.chmod(targetPath, 0o700)
              return { targetPath, transferInfo }
            }
            if (existingTarget) await fsp.rm(targetPath, { force: true })

            const transferPath = await downloadTransfer(
              transferInfo,
              releaseDirectory,
              selectedDelta ? 'application/vnd.fanotes.delta, application/octet-stream;q=0.9' : platformConfig.accept,
            )
            if (selectedDelta) {
              await applyDeltaPatch({
                patchPath: transferPath,
                sourcePath,
                outputPath: targetPath,
                expected: {
                  platform: platform === 'win32' ? 'windows' : 'linux',
                  baseVersion: currentVersion,
                  targetVersion: manifest.latestVersion,
                  source: selectedDelta.source,
                  target: selectedDelta.target,
                },
                signal: activeDownloadController?.signal,
              })
              await fsp.rm(transferPath, { force: true })
            }
            if (platform === 'linux') await fsp.chmod(targetPath, 0o700)
            return { targetPath, transferInfo }
          }

          if (delta) {
            try {
              deltaSource = await resolveDeltaSource(delta)
            } catch (error) {
              logger.warn('Die lokale Delta-Basis ist nicht kompatibel; FaNotes verwendet das signierte Vollpaket:', error?.message ?? error)
              delta = null
            }
          }
          let staged
          if (delta) {
            try {
              staged = await stageSelectedUpdate(delta, deltaSource)
            } catch (error) {
              if (downloadCancelled || downloadTimedOut) throw error
              logger.warn('Das Delta-Update konnte nicht sicher rekonstruiert werden; FaNotes verwendet das signierte Vollpaket:', error?.message ?? error)
              delta = null
              staged = await stageSelectedUpdate(null, null)
            }
          } else {
            staged = await stageSelectedUpdate(null, null)
          }
          downloadedPath = staged.targetPath
          downloadedDelta = delta
          const installInfo = delta?.target ?? packageInfo
          await rememberPendingInstall({
            version: manifest.latestVersion,
            fileName: installInfo.fileName,
            sha256: installInfo.sha256,
            sizeBytes: installInfo.sizeBytes,
            usedDelta: Boolean(delta),
          })
          reportOutcome('downloaded')
          return emit({
            status: 'downloaded',
            downloadedBytes: staged.transferInfo.sizeBytes,
            totalBytes: staged.transferInfo.sizeBytes,
            progress: 1,
            installationKind: delta ? (platform === 'win32' ? 'differential-windows' : 'differential-appimage') : state.installationKind,
            error: null,
            block: null,
          })
        } catch (error) {
          downloadedDelta = null
          const diagnosis = await failUpdate('download', packageInfo?.url, error)
          if (!downloadCancelled) reportOutcome('failed', diagnosis.kind === 'unknown' && /SHA-256/u.test(String(error?.message)) ? 'checksum' : diagnosis.kind)
          if (!downloadCancelled && settings().autoDownloadUpdates) scheduleRetry('download')
          return emit({ status: 'error', failedPhase: 'download', error: diagnosis.message, block: publicUpdateBlock(diagnosis) })
        }
      } finally {
        locks.releaseWork()
      }
    })().finally(() => { downloadPromise = null })
    return downloadPromise
  }

  const determineInstallTarget = async () => {
    const currentAppImage = typeof appImagePath === 'string' && path.isAbsolute(appImagePath) ? path.resolve(appImagePath) : null
    if (currentAppImage) {
      try {
        const info = await fsp.lstat(currentAppImage)
        if (info.isFile() && !info.isSymbolicLink()) {
          await fsp.access(currentAppImage, fs.constants.R_OK | fs.constants.W_OK)
          await fsp.access(path.dirname(currentAppImage), fs.constants.W_OK)
          return { kind: 'appimage', target: currentAppImage }
        }
      } catch {
        // A read-only or linked AppImage is migrated to the managed location.
      }
    }
    return {
      kind: 'managed-appimage',
      target: path.join(app.getPath('home'), '.local', 'opt', 'FaNotes', 'FaNotes.AppImage'),
    }
  }

  const writeManagedDesktopEntry = async (target) => {
    const applicationsDirectory = path.join(app.getPath('home'), '.local', 'share', 'applications')
    const desktopPath = path.join(applicationsDirectory, 'fanotes.desktop')
    const iconsDirectory = path.join(app.getPath('home'), '.local', 'share', 'icons', 'hicolor', '512x512', 'apps')
    const installedIconPath = path.join(iconsDirectory, 'fanotes.png')
    let iconValue = 'fanotes'
    const packagedIconPath = typeof process.resourcesPath === 'string'
      ? path.resolve(process.resourcesPath, '..', 'fanotes.png')
      : null
    if (packagedIconPath) {
      try {
        // stat: in an AppImage fanotes.png is a symlink into usr/share/icons, so lstat made this copy always skip.
        const iconInfo = await fsp.stat(packagedIconPath)
        if (iconInfo.isFile() && iconInfo.size > 0 && iconInfo.size <= 4 * 1024 * 1024) {
          await fsp.mkdir(iconsDirectory, { recursive: true, mode: 0o700 })
          const destinationInfo = await fsp.lstat(installedIconPath).catch((error) => {
            if (error?.code === 'ENOENT') return null
            throw error
          })
          if (destinationInfo?.isSymbolicLink()) throw new Error('Das Symbolziel ist ein symbolischer Link.')
          await fsp.copyFile(packagedIconPath, installedIconPath, fs.constants.COPYFILE_FICLONE)
          // Leftover fanotes icons of other sizes (an older logo) would win over the 512px file in the icon theme.
          const hicolorDirectory = path.dirname(path.dirname(path.dirname(installedIconPath)))
          for (const entry of await fsp.readdir(hicolorDirectory, { withFileTypes: true }).catch(() => [])) {
            if (!entry.isDirectory() || entry.name === '512x512') continue
            for (const name of ['fanotes.png', 'fanotes.svg']) await fsp.rm(path.join(hicolorDirectory, entry.name, 'apps', name), { force: true }).catch(() => undefined)
          }
          await fsp.chmod(installedIconPath, 0o644)
          iconValue = installedIconPath
        }
      } catch (error) {
        logger.warn('Das FaNotes-Symbol konnte für den Benutzer-Launcher nicht kopiert werden:', error?.message ?? error)
      }
    }
    const escapedTarget = desktopEscape(target)
    const escapedIcon = desktopEscape(iconValue)
    const content = `[Desktop Entry]\nType=Application\nName=FaNotes\nComment=Markdown-Notizen mit Handschrift\nExec="${escapedTarget}" %U\nTryExec="${escapedTarget}"\nIcon=${escapedIcon}\nTerminal=false\nCategories=Education;Office;\nMimeType=text/markdown;\nStartupNotify=true\nX-FaNotes-Managed=true\n`
    await fsp.mkdir(applicationsDirectory, { recursive: true, mode: 0o700 })
    let existing = ''
    try {
      const info = await fsp.lstat(desktopPath)
      if (info.isSymbolicLink()) {
        logger.warn('Der FaNotes-Launcher ist ein symbolischer Link und wird nicht verändert.')
        return
      }
      if (!info.isFile() || info.size > 64 * 1024) return
      existing = await fsp.readFile(desktopPath, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        logger.warn('Der bestehende FaNotes-Launcher konnte nicht geprüft werden:', error?.message ?? error)
        return
      }
    }
    if (!shouldReplaceManagedDesktopFile(existing)) {
      logger.warn('Ein bestehender FaNotes-Launcher wird nicht ersetzt, weil er nicht von FaNotes verwaltet wird.')
      return
    }
    const temporary = `${desktopPath}.${process.pid}.tmp`
    await fsp.writeFile(temporary, content, { encoding: 'utf8', mode: 0o644 })
    try {
      await fsp.rename(temporary, desktopPath)
    } catch (error) {
      await fsp.rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }

  const rotateInstallLog = async (logPath) => {
    const info = await fsp.stat(logPath).catch(() => null)
    if (info && info.size > MAX_INSTALL_LOG_BYTES) await fsp.rename(logPath, `${logPath}.1`).catch(() => {})
  }

  /**
   * Windows: starts the helper through WINDOWS_LAUNCHER and returns its pid,
   * or null when the launcher could not start it.
   */
  const launchWindowsHelper = async (helperArgs, env, method) => {
    const launcherPath = path.join(updaterRoot, 'launch-helper.ps1')
    await fsp.writeFile(launcherPath, WINDOWS_LAUNCHER, { encoding: 'utf8', mode: 0o600 })
    const encoded = Buffer.from(JSON.stringify(helperArgs), 'utf8').toString('base64')
    let child
    try {
      child = spawnImpl('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', launcherPath, '-Arguments', encoded, '-Method', method,
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env })
    } catch (error) {
      logger.warn('Der Windows-Starter des Installationshelfers konnte nicht gestartet werden:', error?.message ?? error)
      return null
    }
    const run = await runToExit(child, WINDOWS_LAUNCHER_TIMEOUT_MS)
    const match = /pid=(\d+) via=([a-z-]+)/u.exec(run.stdout)
    const pid = match ? Number(match[1]) : NaN
    if (run.code !== 0 || !Number.isSafeInteger(pid) || pid <= 0) {
      logger.warn(`Der Windows-Starter des Installationshelfers ist fehlgeschlagen (code=${run.code ?? (run.timedOut ? 'timeout' : 'error')}): ${(run.stderr || run.error?.message || '').trim().slice(0, 300)}`)
      return null
    }
    return { pid, via: match[2] }
  }

  /** Waits for the helper's first action (HELPER_STARTED_FILE with this attempt id). */
  const waitForHelperStart = async (attemptId, pid) => {
    const deadline = Date.now() + helperStartTimeoutMs
    for (;;) {
      const marker = await readSmallJson(helperStartedPath)
      if (marker?.attempt === attemptId) {
        return { started: true, pid: Number.isSafeInteger(marker.pid) && marker.pid > 0 ? marker.pid : pid }
      }
      const alive = Number.isSafeInteger(pid) && pid > 0 ? isAlive(pid) : null
      if (alive === false) {
        // It may have written the marker and finished in between.
        const last = await readSmallJson(helperStartedPath)
        return last?.attempt === attemptId ? { started: true, pid } : { started: false, pid }
      }
      if (Date.now() >= deadline) {
        // Still running but silent: a slow start (antivirus scan) rather than a dead helper.
        if (alive) logger.warn('Der Installationshelfer läuft, hat seinen Start aber noch nicht gemeldet.')
        return { started: alive === true, pid }
      }
      await sleep(100)
    }
  }

  const spawnHelper = async (command, args, installationKind, plan, extraEnv = {}) => {
    if (!locks.acquireInstall({ version: plan.version })) {
      throw new Error('Ein anderes FaNotes-Update wird gerade installiert.')
    }
    // Windows PowerShell 5.1 must load its own modules, not those of a
    // PowerShell 7 that put its PSModulePath into the environment.
    const env = { ...process.env }
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name]
    const attemptId = crypto.randomBytes(12).toString('hex')
    const helperArgs = platform === 'win32' ? [...args, '-AttemptId', attemptId] : args
    env.FANOTES_HELPER_ATTEMPT = attemptId
    Object.assign(env, extraEnv)
    let helperPid = null
    try {
      await fsp.rm(helperStartedPath, { force: true })
      await atomicJsonWrite(installAttemptPath, {
        version: plan.version,
        fromVersion: currentVersion,
        attempt: attemptId,
        installationKind,
        at: new Date().toISOString(),
      })
      // Windows: the launcher (Start-Process, else WMI), then WMI alone, then
      // the old detached start. The next way is tried only when the helper
      // started by the previous one is gone without its started marker.
      const methods = platform === 'win32' ? ['auto', 'cim', 'detached'] : ['detached']
      let start = { started: false, pid: null }
      for (const method of methods) {
        let pid = null
        if (method === 'detached') {
          const child = spawnImpl(command, helperArgs, { detached: true, stdio: 'ignore', windowsHide: true, env })
          await waitForChildSpawn(child)
          child.unref()
          pid = Number.isSafeInteger(child.pid) ? child.pid : null
        } else {
          pid = (await launchWindowsHelper(helperArgs, env, method))?.pid ?? null
          if (!pid) continue
        }
        helperPid = pid
        // The helper releases install.lock when it has swapped or rolled back.
        if (helperPid) locks.handInstallTo(helperPid, { version: plan.version })
        start = await waitForHelperStart(attemptId, helperPid)
        if (start.started) break
        if (method !== 'detached') logger.warn(`Der Installationshelfer (${method}) hat sich nicht gemeldet; FaNotes versucht den nächsten Startweg.`)
      }
      if (!start.started) {
        const error = new Error('Der Installationshelfer ist nicht gestartet. FaNotes bleibt offen und versucht diese Version nicht erneut automatisch. Du kannst das Update in den Einstellungen unter Updates erneut starten.')
        error.code = 'FANOTES_HELPER_DID_NOT_START'
        throw error
      }
      if (start.pid && start.pid !== helperPid) locks.handInstallTo(start.pid, { version: plan.version })
    } catch (error) {
      locks.abandonInstall(helperPid)
      await fsp.rm(installAttemptPath, { force: true }).catch(() => {})
      if (error?.code === 'FANOTES_HELPER_DID_NOT_START') {
        logger.warn(`Der Installationshelfer für ${plan.version} hat sich nicht gemeldet.`)
        reportOutcome('failed', 'helper-did-not-start')
        failedInstall = { version: plan.version, reason: 'helper-did-not-start', at: new Date().toISOString() }
        // This session can still start it from the settings; later starts do not adopt it.
        if (pendingInstall?.version === plan.version) pendingInstall = null
        await persistState().catch(() => {})
      }
      throw error
    }
    installPrepared = true
    stop({ abortDownload: false })
    return emit({ status: 'installing', installationKind, error: null })
  }

  const powershellArgs = (helperPath, parameters) => [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden',
    '-File', helperPath,
    ...Object.entries(parameters).flatMap(([name, value]) => [`-${name}`, String(value)]),
  ]

  /**
   * Hands a verified package to the platform helper, which waits for this
   * process to exit. `quiet` (quit, background) never opens a window;
   * `relaunch` (start-up install, "install now") starts the new version.
   */
  const installPlan = async (plan, mode) => {
    if (!INSTALL_MODES.includes(mode)) throw new Error('Unbekannter Installationsmodus.')
    const info = await fsp.lstat(plan.path)
    if (!info.isFile() || info.isSymbolicLink() || info.size !== plan.sizeBytes || await sha256File(plan.path) !== plan.sha256) {
      downloadedPath = null
      throw new Error('Das vorbereitete Update hat die abschließende Integritätsprüfung nicht bestanden.')
    }
    await fsp.mkdir(updaterRoot, { recursive: true, mode: 0o700 })
    const logPath = path.join(updaterRoot, 'install.log')
    await rotateInstallLog(logPath)
    const common = {
      ExpectedSha: plan.sha256,
      FromVersion: currentVersion,
      ToVersion: plan.version,
      LogFile: logPath,
      ResultFile: installResultPath,
      Mode: mode,
      // Windows helpers take the switches as one base64 JSON argument.
      LaunchArgs: Buffer.from(JSON.stringify(relaunchArgs), 'utf8').toString('base64'),
    }

    if (platform === 'win32') {
      if (windowsPortable || plan.usedDelta) {
        let target
        let executable
        if (windowsPortable) {
          target = path.resolve(portableExecutable)
          executable = target
        } else {
          if (typeof resourcesPath !== 'string' || !path.isAbsolute(resourcesPath)) throw new Error('Der Windows-Installationspfad ist für das Delta-Update ungültig.')
          target = path.resolve(resourcesPath, 'app.asar')
          executable = path.resolve(resourcesPath, '..', 'FaNotes.exe')
        }
        const [targetInfo, executableInfo] = await Promise.all([fsp.lstat(target), fsp.lstat(executable)])
        if (!targetInfo.isFile() || targetInfo.isSymbolicLink() || !executableInfo.isFile() || executableInfo.isSymbolicLink()) throw new Error('Die Windows-Installation kann nicht sicher aktualisiert werden.')
        await fsp.access(path.dirname(target), fs.constants.W_OK)
        const helperPath = path.join(updaterRoot, 'install-swap.ps1')
        await fsp.writeFile(helperPath, WINDOWS_SWAP_HELPER, { encoding: 'utf8', mode: 0o600 })
        return spawnHelper('powershell.exe', powershellArgs(helperPath, {
          ParentPid: helperParentPid,
          Target: target,
          Staged: plan.path,
          Executable: executable,
          ...common,
          // The portable launcher stub stays alive until it has removed the unpacked app.
          StubPid: windowsPortable && Number.isSafeInteger(process.ppid) ? process.ppid : 0,
        }), windowsPortable ? 'windows-portable' : 'differential-windows', plan)
      }
      const executable = typeof resourcesPath === 'string' && path.isAbsolute(resourcesPath)
        ? path.resolve(resourcesPath, '..', 'FaNotes.exe')
        : path.resolve(executablePath)
      const helperPath = path.join(updaterRoot, 'install-windows.ps1')
      await fsp.writeFile(helperPath, WINDOWS_INSTALLER_HELPER, { encoding: 'utf8', mode: 0o600 })
      return spawnHelper('powershell.exe', powershellArgs(helperPath, {
        ParentPid: helperParentPid,
        Installer: plan.path,
        Executable: executable,
        ...common,
      }), 'windows-installer', plan)
    }

    const destination = await determineInstallTarget()
    await fsp.mkdir(path.dirname(destination.target), { recursive: true, mode: 0o700 })
    await fsp.access(path.dirname(destination.target), fs.constants.W_OK)
    if (destination.kind === 'managed-appimage') await writeManagedDesktopEntry(destination.target)

    const helperPath = path.join(updaterRoot, 'install-update.sh')
    await fsp.writeFile(helperPath, INSTALL_HELPER, { encoding: 'utf8', mode: 0o700 })
    await fsp.chmod(helperPath, 0o700)
    return spawnHelper('/bin/sh', [
      helperPath,
      String(helperParentPid),
      destination.target,
      plan.path,
      plan.sha256,
      currentVersion,
      plan.version,
      logPath,
      installResultPath,
      mode,
      ...relaunchArgs,
    ], destination.kind, plan, destination.kind === 'managed-appimage' ? {
      // A tar.gz or distro install is migrated to a user AppImage: if that does not start (no FUSE), the original
      // install is started again and the new launcher entry is removed.
      FANOTES_FALLBACK_EXEC: path.resolve(executablePath),
      FANOTES_MANAGED_DESKTOP: path.join(app.getPath('home'), '.local', 'share', 'applications', 'fanotes.desktop'),
    } : {})
  }

  const prepareInstall = async ({ mode = 'relaunch' } = {}) => {
    if (installPrepared) return snapshot()
    if (!manifest?.updateAvailable || !downloadedPath || state.status !== 'downloaded') {
      throw new Error('Es ist noch kein vollständig geprüftes Update bereit.')
    }
    const installInfo = downloadedDelta?.target ?? manifest.packages[primaryPackage]
    try {
      return await installPlan({
        version: manifest.latestVersion,
        path: downloadedPath,
        sha256: installInfo.sha256,
        sizeBytes: installInfo.sizeBytes,
        usedDelta: Boolean(downloadedDelta),
      }, mode)
    } catch (error) {
      // The old version keeps running; say why the restart did not happen.
      emit({ error: safeErrorMessage(error) })
      throw error
    }
  }

  /** "Install when FaNotes closes" for this session, even if automatic installs are switched off. */
  const requestInstallOnQuit = (requested = true) => {
    installOnQuitRequested = Boolean(requested) && state.status === 'downloaded'
    return emit({})
  }

  /**
   * The background run may have staged an update while this app was open.
   * Its pendingInstall entry was written right after a verified check, and the
   * file is checked again by size and SHA-256 here and by the helper.
   */
  const persistedPendingPlan = async () => {
    await loadPersistentState()
    const pending = pendingInstall
    if (!pending || pending.channel !== settings().updateChannel) return null
    if (compareVersions(pending.version, currentVersion) <= 0 || pending.version === failedInstall?.version) return null
    if (pending.usedDelta && platform === 'win32' && windowsPortable) return null
    const candidatePath = path.join(updaterRoot, pending.version, pending.fileName)
    const info = await fsp.lstat(candidatePath).catch(() => null)
    if (!info?.isFile() || info.isSymbolicLink() || info.size !== pending.sizeBytes) return null
    if (await sha256File(candidatePath) !== pending.sha256) return null
    return { version: pending.version, path: candidatePath, sha256: pending.sha256, sizeBytes: pending.sizeBytes, usedDelta: pending.usedDelta }
  }

  /** Quit path: install what this app or the background run has verified, without a window. */
  const installOnQuit = async () => {
    if (!supported || installPrepared || !(settings().installUpdatesOnQuit || installOnQuitRequested)) return false
    if (state.status === 'downloaded' && downloadedPath) {
      // A version whose install never completed is installed again only on request.
      if (manifest?.latestVersion === failedInstall?.version && !installOnQuitRequested) return false
      const next = await prepareInstall({ mode: 'quiet' })
      return next.status === 'installing'
    }
    if (checkPromise || downloadPromise || state.status === 'downloading' || state.status === 'checking') return false
    const plan = await persistedPendingPlan()
    if (!plan) return false
    const next = await installPlan(plan, 'quiet')
    return next.status === 'installing'
  }

  const shouldInstallAutomatically = () => Boolean(
    settings().installUpdatesOnQuit &&
    manifest?.latestVersion !== failedInstall?.version &&
    state.status === 'downloaded' &&
    downloadedPath &&
    !installPrepared,
  )

  const shouldInstallOnQuit = () => shouldInstallAutomatically()

  /**
   * Seamless path for the next cold start: adopt a previously downloaded
   * package (or finish a quiet check/download), then hand off to the install
   * helper before the user keeps working on the old binary.
   */
  const applyPendingInstallOnLaunch = async ({ prepare = true } = {}) => {
    if (!supported || !settings().installUpdatesOnQuit || applyingLaunchInstall || installPrepared) {
      return { installStarted: false, ready: false, state: snapshot() }
    }
    applyingLaunchInstall = true
    try {
      let next = snapshot()
      if (next.status !== 'downloaded') {
        next = await check({ manual: false })
      }
      // Only a package that was already verified when this check finished
      // restarts the app. A download that has just begun (or any retry) never
      // does: it would interrupt the user minutes into their work, so it is
      // installed when FaNotes closes instead.
      if (next.status !== 'downloaded' || !downloadedPath) {
        return { installStarted: false, ready: false, state: snapshot() }
      }
      if (!prepare) return { installStarted: false, ready: true, state: next }
      next = await prepareInstall({ mode: 'relaunch' })
      return { installStarted: next.status === 'installing', ready: true, state: next }
    } catch (error) {
      logger.warn('Automatische Installation beim Start fehlgeschlagen:', error?.message ?? error)
      return { installStarted: false, ready: false, state: emit({ status: 'error', error: safeErrorMessage(error) }) }
    } finally {
      applyingLaunchInstall = false
    }
  }

  const schedule = () => {
    if (!started || !supported || !settings().autoCheckUpdates) return
    if (!initialTimer && !checkPromise) {
      initialTimer = setTimeout(() => {
        initialTimer = null
        void check().catch(() => {})
      }, INITIAL_CHECK_DELAY_MS)
      initialTimer.unref?.()
    }
    if (!intervalTimer) {
      intervalTimer = setInterval(() => {
        if (settings().autoCheckUpdates) void check().catch(() => {})
      }, CHECK_INTERVAL_MS)
      intervalTimer.unref?.()
    }
  }

  const configure = () => {
    const previousChannel = activeChannel
    const requestedChannel = activateConfiguredChannel()
    if (settings().autoCheckUpdates) schedule()
    else {
      if (initialTimer) clearTimeout(initialTimer)
      if (intervalTimer) clearInterval(intervalTimer)
      initialTimer = null
      intervalTimer = null
    }
    emit({})
    if (started && requestedChannel !== previousChannel && settings().autoCheckUpdates) void check().catch(() => {})
  }

  let initialized = null
  /** State, install results and disk cleanup, without timers (the background run uses this). */
  const initialize = ({ consumeInstallResult = true } = {}) => {
    initialized ??= (async () => {
      await loadPersistentState()
      await fsp.mkdir(updaterRoot, { recursive: true, mode: 0o700 })
      await readInstallResult({ consume: consumeInstallResult })
      await evaluateInstallAttempt({ consume: consumeInstallResult })
      await removeObsoleteStagedReleases()
    })()
    return initialized
  }

  const setBackgroundInfo = (info) => {
    emit({ background: info && typeof info === 'object' ? { ...info } : null })
  }

  /** The renderer showed the "updated" note; it is not repeated. */
  const acknowledgeJustUpdated = () => {
    if (state.justUpdated) emit({ justUpdated: null })
    return snapshot()
  }

  const start = async () => {
    if (started) return snapshot()
    started = true
    await initialize()
    activateConfiguredChannel()
    // Periodic quiet checks/downloads. Seamless install-on-launch is invoked
    // explicitly by the main process after start so tests and packaging do not
    // accidentally spawn the install helper.
    schedule()
    emit({})
    return snapshot()
  }

  const stop = ({ abortDownload = true } = {}) => {
    started = false
    if (initialTimer) clearTimeout(initialTimer)
    if (intervalTimer) clearInterval(intervalTimer)
    initialTimer = null
    intervalTimer = null
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
    if (abortDownload) {
      downloadCancelled = true
      activeDownloadController?.abort()
    }
  }

  return {
    start,
    stop,
    configure,
    check,
    download,
    prepareInstall,
    requestInstallOnQuit,
    applyPendingInstallOnLaunch,
    installOnQuit,
    shouldInstallOnQuit,
    shouldInstallAutomatically,
    initialize,
    setBackgroundInfo,
    acknowledgeJustUpdated,
    getState: snapshot,
    updaterRoot,
    locks,
    isSupported: () => supported,
    installationKind: fullInstallationKind,
  }
}

module.exports = {
  createProxyAwareFetch,
  collectRelaunchArgs,
  CHECK_INTERVAL_MS,
  EXPECTED_KEY_ID,
  INSTALL_HELPER,
  INSTALL_MODES,
  INSTALL_RESULT_FILE,
  HELPER_STARTED_FILE,
  INSTALL_ATTEMPT_FILE,
  WINDOWS_INSTALLER_HELPER,
  WINDOWS_LAUNCHER,
  WINDOWS_SWAP_HELPER,
  reduceReleaseList,
  PLATFORM_RELEASES,
  UPDATE_API,
  RELEASE_FEED_URL,
  parseReleaseFeed,
  UPDATE_EVENT,
  WINDOWS_DELTA_HELPER,
  WINDOWS_INSTALLER_ARGS,
  compareVersions,
  createUpdateManager,
  pickUpdateRelease,
  shouldReplaceManagedDesktopFile,
  waitForChildSpawn,
  diagnoseUpdateFailure,
  isPrivateAddress,
  stableStringify,
  githubReleaseAssetUrl,
  verifyManifest,
}
