'use strict'

// Conversion engines for Office -> PDF, best first:
//   1. Microsoft Word / PowerPoint through COM (Windows, hidden PowerShell)
//   2. LibreOffice headless (soffice)
//   3. the built-in renderer (always available; done by the caller with Chromium)
// Everything here that builds commands is pure so it can be unit tested without
// Office. Paths never appear inside script text: they travel in environment
// variables, which sidesteps quoting for spaces, quotes and umlauts.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { originalName } = require('./windowsNames.mjs')
const { spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')

// `builtin` marks the formats the built-in renderer reads (OOXML only); `com` the ones Word/PowerPoint open through COM.
// Spreadsheets have no COM script: LibreOffice is their only engine.
const OFFICE_KINDS = Object.freeze({
  '.docx': { kind: 'word', label: 'Word', nameSuffix: 'Word', builtin: true },
  '.doc': { kind: 'word', label: 'Word', nameSuffix: 'Word', builtin: false },
  '.rtf': { kind: 'word', label: 'Word', nameSuffix: 'Word', builtin: false },
  '.odt': { kind: 'word', label: 'Word', nameSuffix: 'Word', builtin: false },
  '.pptx': { kind: 'powerpoint', label: 'PowerPoint', nameSuffix: 'PowerPoint', builtin: true },
  '.ppt': { kind: 'powerpoint', label: 'PowerPoint', nameSuffix: 'PowerPoint', builtin: false },
  '.odp': { kind: 'powerpoint', label: 'PowerPoint', nameSuffix: 'PowerPoint', builtin: false },
  '.xlsx': { kind: 'excel', label: 'Excel', nameSuffix: 'Excel', builtin: false },
  '.xls': { kind: 'excel', label: 'Excel', nameSuffix: 'Excel', builtin: false },
  '.ods': { kind: 'excel', label: 'Excel', nameSuffix: 'Excel', builtin: false },
})
const ENGINE_TIMEOUT_MS = 120_000
const SRC_VAR = 'FANOTES_OFFICE_SRC'
const DST_VAR = 'FANOTES_OFFICE_DST'
const PID_VAR = 'FANOTES_OFFICE_PID_FILE'
/** Exit code the scripts use for "this Office application is not installed". */
const NOT_INSTALLED = 3

function officeKindOf(fileName) {
  return OFFICE_KINDS[path.extname(String(fileName)).toLocaleLowerCase('en-US')] ?? null
}

/** `~$Name.docx` owner files, `.~lock.*` and hidden files are not documents. */
function isOfficeTempName(fileName) {
  const name = originalName(path.basename(String(fileName)))
  return name.startsWith('~$') || name.startsWith('.') || name.startsWith('~WRL') || /^\.~lock\./u.test(name)
}

/**
 * PowerShell lines that record the PID of the Office process this script started.
 * They diff the running processes before and after New-Object: when COM attached
 * to an instance the user already had open, no new PID appears and nothing is
 * written, so a timeout can never kill the user's own Word/PowerPoint.
 */
function pidSnapshot(processName) {
  return `$pidFile = $env:${PID_VAR}
$before = @()
try { $before = @(Get-Process -Name ${processName} -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) } catch {}
`
}
function pidRecord(processName) {
  return `  if ($pidFile) {
    try {
      $started = @(Get-Process -Name ${processName} -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
      if ($started.Count -eq 1) { Set-Content -LiteralPath $pidFile -Value $started[0] -Encoding ASCII }
    } catch {}
  }
`
}

function wordScript() {
  return `$ErrorActionPreference = 'Stop'
$src = $env:${SRC_VAR}
$dst = $env:${DST_VAR}
if (-not (Test-Path 'Registry::HKEY_CLASSES_ROOT\\Word.Application')) { exit ${NOT_INSTALLED} }
${pidSnapshot('WINWORD')}$app = $null
$doc = $null
try {
  $app = New-Object -ComObject Word.Application
${pidRecord('WINWORD')}  $app.Visible = $false
  $app.DisplayAlerts = 0
  # msoAutomationSecurityForceDisable: macros never run.
  $app.AutomationSecurity = 3
  # FileName, ConfirmConversions=false, ReadOnly=true, AddToRecentFiles=false
  $doc = $app.Documents.Open($src, $false, $true, $false)
  # wdExportFormatPDF = 17
  $doc.ExportAsFixedFormat($dst, 17)
} finally {
  if ($doc) { try { $doc.Close(0) } catch {} }
  if ($app) {
    try { if ($app.Documents.Count -eq 0) { $app.Quit(0) } } catch {}
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
  }
}
`
}

function powerPointScript() {
  return `$ErrorActionPreference = 'Stop'
$src = $env:${SRC_VAR}
$dst = $env:${DST_VAR}
if (-not (Test-Path 'Registry::HKEY_CLASSES_ROOT\\PowerPoint.Application')) { exit ${NOT_INSTALLED} }
${pidSnapshot('POWERPNT')}$app = $null
$presentation = $null
try {
  $app = New-Object -ComObject PowerPoint.Application
${pidRecord('POWERPNT')}  # msoAutomationSecurityForceDisable: macros never run.
  $app.AutomationSecurity = 3
  # FileName, ReadOnly=msoTrue, Untitled=msoFalse, WithWindow=msoFalse
  $presentation = $app.Presentations.Open($src, -1, 0, 0)
  # ppSaveAsPDF = 32
  $presentation.SaveAs($dst, 32)
} finally {
  if ($presentation) { try { $presentation.Close() } catch {} }
  if ($app) {
    try { if ($app.Presentations.Count -eq 0) { $app.Quit() } } catch {}
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
  }
}
`
}

/** PowerShell invocation for a COM engine. The script travels as -EncodedCommand (UTF-16LE base64). */
function buildComCommand(kind, sourcePath, outputPath, { powershell = 'powershell.exe', pidFile = null } = {}) {
  const script = kind === 'word' ? wordScript() : kind === 'powerpoint' ? powerPointScript() : null
  if (!script) throw new Error(`Unknown Office kind: ${kind}`)
  return {
    command: powershell,
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    env: { [SRC_VAR]: sourcePath, [DST_VAR]: outputPath, ...(pidFile ? { [PID_VAR]: pidFile } : {}) },
    imageName: kind === 'word' ? 'WINWORD.EXE' : 'POWERPNT.EXE',
    script,
  }
}

function buildSofficeCommand(soffice, sourcePath, outDir, profileDir) {
  return {
    command: soffice,
    args: [
      `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
      '--headless', '--invisible', '--norestore', '--nolockcheck', '--nodefault', '--nologo', '--nofirststartwizard',
      '--convert-to', 'pdf', '--outdir', outDir, sourcePath,
    ],
  }
}

function sofficeCandidates({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean)
    return roots.map((root) => path.win32.join(root, 'LibreOffice', 'program', 'soffice.exe'))
  }
  return ['/usr/bin/soffice', '/usr/bin/libreoffice', '/usr/local/bin/soffice', '/usr/lib/libreoffice/program/soffice', '/usr/lib64/libreoffice/program/soffice', '/opt/libreoffice/program/soffice', '/snap/bin/libreoffice', '/var/lib/flatpak/exports/bin/org.libreoffice.LibreOffice']
}

/** First existing LibreOffice binary: explicit override, PATH, then the usual install folders. */
function findSoffice({ platform = process.platform, env = process.env, exists = (file) => { try { return fs.statSync(file).isFile() } catch { return false } } } = {}) {
  if (env.FANOTES_SOFFICE && exists(env.FANOTES_SOFFICE)) return env.FANOTES_SOFFICE
  const names = platform === 'win32' ? ['soffice.exe'] : ['soffice', 'libreoffice']
  const separator = platform === 'win32' ? ';' : ':'
  for (const directory of String(env.PATH ?? env.Path ?? '').split(separator).filter(Boolean)) {
    for (const name of names) {
      const candidate = (platform === 'win32' ? path.win32 : path.posix).join(directory, name)
      if (exists(candidate)) return candidate
    }
  }
  return sofficeCandidates({ platform, env }).find(exists) ?? null
}

/**
 * Ordered engine list for one document kind. `FANOTES_OFFICE_ENGINE` (builtin,
 * libreoffice, com) narrows it, which is how tests pin an engine.
 */
function planEngines({ kind, extension = null, platform = process.platform, soffice = null, env = process.env, disabled = new Set() } = {}) {
  const forced = String(env.FANOTES_OFFICE_ENGINE ?? '').toLowerCase()
  const plan = []
  if (platform === 'win32' && (kind === 'word' || kind === 'powerpoint') && (!forced || forced === 'com') && !disabled.has('com')) plan.push('com')
  if (soffice && (!forced || forced === 'libreoffice') && !disabled.has('libreoffice')) plan.push('libreoffice')
  // Only .docx/.pptx can be drawn by the built-in renderer; every other format needs a real office suite.
  const builtinCan = extension === null || OFFICE_KINDS[String(extension).toLocaleLowerCase('en-US')]?.builtin === true
  if (builtinCan && (!forced || forced === 'builtin' || plan.length === 0)) plan.push('builtin')
  return plan
}

/** PID a COM script recorded for the Office process it started; null when none or malformed. */
function readOfficePid(pidFile) {
  try {
    const text = fs.readFileSync(pidFile, 'utf8').trim()
    const pid = /^\d{1,9}$/u.test(text) ? Number(text) : 0
    return pid > 4 ? pid : null
  } catch { return null }
}

function runProcess({ command, args, env = {}, timeoutMs = ENGINE_TIMEOUT_MS, cwd, platform = process.platform, pidFile = null, imageName = null }) {
  return new Promise((resolve) => {
    let settled = false
    let output = ''
    let child
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ output: output.slice(-2000), ...result })
    }
    try {
      child = spawn(command, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        // Own process group on POSIX so a timeout can end the whole tree (soffice starts soffice.bin as a child).
        detached: platform !== 'win32' })
    } catch (error) {
      resolve({ code: -1, output: '', error })
      return
    }
    const timer = setTimeout(() => {
      try {
        if (platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
        else if (child.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') } }
        else child.kill('SIGKILL')
        // The PowerShell kill leaves an Office instance it started running: end that one too (never a user's own).
        const officePid = platform === 'win32' && pidFile && imageName ? readOfficePid(pidFile) : null
        if (officePid) spawn('taskkill', ['/PID', String(officePid), '/F', '/FI', `IMAGENAME eq ${imageName}`], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
      } catch { /* already gone */ }
      finish({ code: -1, timedOut: true })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })
    child.on('error', (error) => finish({ code: -1, error }))
    child.on('close', (code) => finish({ code }))
  })
}

module.exports = {
  OFFICE_KINDS, ENGINE_TIMEOUT_MS, SRC_VAR, DST_VAR, PID_VAR, NOT_INSTALLED, readOfficePid,
  officeKindOf, isOfficeTempName, buildComCommand, buildSofficeCommand, sofficeCandidates, findSoffice, planEngines, runProcess,
}
