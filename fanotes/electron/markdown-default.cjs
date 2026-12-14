'use strict'

// FaNotes as a program for Markdown files (.md, .markdown).
// - Linux: every launcher FaNotes writes lists text/markdown, so it appears under "Open with". The default program is
//   never changed by FaNotes on its own; the settings button ("FaNotes als Standard für Markdown-Dateien") runs
//   `xdg-mime default`. A launcher that FaNotes did not write is never touched.
// - Windows: the installer registers FaNotes for "Open with" (build/installer.nsh). Windows does not let a program make
//   itself the default, so the settings button opens the system page for default apps at FaNotes.

const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const MARKDOWN_MIME = 'text/markdown'
const MANAGED_MARKER = 'X-FaNotes-Managed=true'
const HANDLER_NAME = 'fanotes-url-handler.desktop'
/** The name Windows lists FaNotes under in its default apps (HKCU\Software\RegisteredApplications). */
const WINDOWS_APP_NAME = 'FaNotes'

const run = (command, args, { timeout = 10_000 } = {}) => new Promise((resolve) => {
  try {
    execFile(command, args, { timeout, windowsHide: true }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout ?? '').trim() }))
  } catch {
    resolve({ ok: false, stdout: '' })
  }
})

const dataHomeOf = ({ home, dataHome }) => {
  const base = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home || '', '.local', 'share')
  return path.isAbsolute(base) ? base : ''
}

/**
 * Adds text/markdown to the MimeType line of the launcher FaNotes manages (written by the updater or install.sh before
 * this version). Returns true when the file changed. A launcher without the marker, a link or a big file is left alone.
 */
async function ensureManagedLauncherMarkdown({ home, dataHome, runCommand = run } = {}) {
  try {
    const base = dataHomeOf({ home, dataHome })
    if (!base) return false
    const applications = path.join(base, 'applications')
    const desktopPath = path.join(applications, 'fanotes.desktop')
    const info = await fs.promises.lstat(desktopPath).catch(() => null)
    if (!info || !info.isFile() || info.size > 64 * 1024) return false
    const desktop = await fs.promises.readFile(desktopPath, 'utf8')
    if (!desktop.includes(MANAGED_MARKER)) return false
    const line = /^MimeType=(.*)$/mu.exec(desktop)
    const kinds = line ? line[1].split(';').filter(Boolean) : []
    if (kinds.includes(MARKDOWN_MIME)) return false
    const next = line
      ? desktop.replace(/^MimeType=.*$/mu, () => `MimeType=${[...kinds, MARKDOWN_MIME].join(';')};`)
      : `${desktop.replace(/\n*$/u, '\n')}MimeType=${MARKDOWN_MIME};\n`
    const temporary = `${desktopPath}.${process.pid}.tmp`
    await fs.promises.writeFile(temporary, next, { mode: 0o644 })
    await fs.promises.rename(temporary, desktopPath)
    await runCommand('update-desktop-database', [applications])
    return true
  } catch {
    return false
  }
}

/**
 * The launcher file name that stands for this FaNotes: the package's `fanotes.desktop` for a system install, the managed
 * launcher when there is one, else the hidden handler that an AppImage or tar.gz writes.
 */
async function linuxDesktopId({ systemInstall, home, dataHome } = {}) {
  if (systemInstall) return 'fanotes.desktop'
  const base = dataHomeOf({ home, dataHome })
  if (base) {
    const managed = await fs.promises.readFile(path.join(base, 'applications', 'fanotes.desktop'), 'utf8').catch(() => '')
    if (managed.includes(MANAGED_MARKER)) return 'fanotes.desktop'
  }
  return HANDLER_NAME
}

/**
 * What the settings show: whether the control applies, and whether FaNotes already is the default.
 * `portable`: a portable Windows build registers nothing, so there is nothing to choose.
 */
async function markdownDefaultStatus({ platform = process.platform, portable = false, systemInstall = false, home, dataHome, runCommand = run } = {}) {
  if (platform === 'linux') {
    const id = await linuxDesktopId({ systemInstall, home, dataHome })
    const query = await runCommand('xdg-mime', ['query', 'default', MARKDOWN_MIME])
    // `xdg-mime` missing: the control still works through `xdg-mime default` only when the tool exists, so hide it.
    if (query.ok === false && !query.stdout) {
      const probe = await runCommand('xdg-mime', ['--version'])
      if (!probe.ok) return { supported: false, platform, isDefault: false }
    }
    return { supported: true, platform, isDefault: query.stdout === id || query.stdout === HANDLER_NAME || query.stdout === 'fanotes.desktop' }
  }
  if (platform === 'win32') return { supported: !portable, platform, isDefault: false }
  return { supported: false, platform, isDefault: false }
}

/**
 * Makes FaNotes the default program for Markdown files on Linux (`xdg-mime default`), or opens the Windows page for
 * default apps at FaNotes. Returns what happened; never throws.
 */
async function setMarkdownDefault({ platform = process.platform, portable = false, systemInstall = false, home, dataHome, runCommand = run, openSettings } = {}) {
  try {
    if (platform === 'linux') {
      const id = await linuxDesktopId({ systemInstall, home, dataHome })
      if (id === 'fanotes.desktop' && !systemInstall) await ensureManagedLauncherMarkdown({ home, dataHome, runCommand })
      const results = [await runCommand('xdg-mime', ['default', id, MARKDOWN_MIME]), await runCommand('xdg-mime', ['default', id, 'text/x-markdown'])]
      return { ok: results[0].ok, kind: 'set' }
    }
    if (platform === 'win32' && !portable && typeof openSettings === 'function') {
      await openSettings(`ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(WINDOWS_APP_NAME)}`)
      return { ok: true, kind: 'settings' }
    }
    return { ok: false, kind: 'unsupported' }
  } catch {
    return { ok: false, kind: 'error' }
  }
}

module.exports = {
  HANDLER_NAME,
  MARKDOWN_MIME,
  WINDOWS_APP_NAME,
  ensureManagedLauncherMarkdown,
  markdownDefaultStatus,
  setMarkdownDefault,
}
