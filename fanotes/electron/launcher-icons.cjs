'use strict'

// Keeps the launcher icons of an installed FaNotes in step with the running version.
//
// Why: the in-app updater writes the managed Linux launcher (fanotes.desktop + hicolor icon) from the OLD app, just
// before it swaps the AppImage, so the user's launcher kept the old logo after an update. On Windows the shell caches
// icon bitmaps per path, so the updated exe and its shortcuts kept showing the old logo. Both are refreshed here on
// the first start of the new version. Everything is best effort and never throws.

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const MANAGED_MARKER = 'X-FaNotes-Managed=true'
const MAX_ICON_BYTES = 4 * 1024 * 1024

const run = (command, args) => new Promise((resolve) => {
  try {
    execFile(command, args, { timeout: 15_000, windowsHide: true }, () => resolve())
  } catch {
    resolve()
  }
})

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

/**
 * Linux (managed AppImage launcher only): copies the packaged icon over the installed hicolor icon when the bytes differ (and removes leftover fanotes icons of other sizes),
 * points the managed .desktop entry at it and tells the desktop to re-read icons and menus. Returns true when something changed.
 */
async function refreshLinuxLauncherIcon({ home, dataHome, packagedIconPath, runCommand = run } = {}) {
  try {
    const base = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home || '', '.local', 'share')
    if (!path.isAbsolute(base) || !packagedIconPath || !path.isAbsolute(packagedIconPath)) return false
    const applications = path.join(base, 'applications')
    const desktopPath = path.join(applications, 'fanotes.desktop')
    const desktopInfo = await fs.promises.lstat(desktopPath).catch(() => null)
    if (!desktopInfo || !desktopInfo.isFile() || desktopInfo.size > 64 * 1024) return false
    const desktop = await fs.promises.readFile(desktopPath, 'utf8')
    // A launcher that FaNotes did not write (a package, AppImageLauncher, the user) is not ours to touch.
    if (!desktop.includes(MANAGED_MARKER)) return false

    // stat, not lstat: inside an AppImage, fanotes.png is a symlink to usr/share/icons/hicolor/512x512/apps/fanotes.png.
    const sourceInfo = await fs.promises.stat(packagedIconPath).catch(() => null)
    if (!sourceInfo || !sourceInfo.isFile() || sourceInfo.size <= 0 || sourceInfo.size > MAX_ICON_BYTES) return false
    const source = await fs.promises.readFile(packagedIconPath)

    const hicolor = path.join(base, 'icons', 'hicolor')
    const iconDirectory = path.join(hicolor, '512x512', 'apps')
    const installedIcon = path.join(iconDirectory, 'fanotes.png')
    const installedInfo = await fs.promises.lstat(installedIcon).catch(() => null)
    if (installedInfo?.isSymbolicLink()) return false
    let changed = false
    const current = installedInfo?.isFile() ? await fs.promises.readFile(installedIcon).catch(() => null) : null
    if (!current || sha256(current) !== sha256(source)) {
      await fs.promises.mkdir(iconDirectory, { recursive: true, mode: 0o700 })
      const temporary = `${installedIcon}.${process.pid}.tmp`
      await fs.promises.writeFile(temporary, source, { mode: 0o644 })
      await fs.promises.rename(temporary, installedIcon)
      changed = true
    }

    // Older launchers (or other tools) can leave fanotes icons in other hicolor sizes. The theme prefers the closest size
    // over the 512px file above, so one stale old-logo file would keep the old icon in menus and docks: drop them.
    for (const entry of await fs.promises.readdir(hicolor, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue
      for (const name of ['fanotes.png', 'fanotes.svg']) {
        const stale = path.join(hicolor, entry.name, 'apps', name)
        if (stale === installedIcon) continue
        const info = await fs.promises.lstat(stale).catch(() => null)
        if (info?.isFile() && info.size <= MAX_ICON_BYTES) { await fs.promises.rm(stale, { force: true }); changed = true }
      }
    }

    // A launcher written without a usable icon (copy failed once) names the theme icon; make it point at the file.
    const iconLine = /^Icon=(.*)$/mu.exec(desktop)
    if (!iconLine || iconLine[1] !== installedIcon) {
      const escaped = installedIcon.replace(/\\/gu, '\\\\')
      const next = iconLine ? desktop.replace(/^Icon=.*$/mu, () => `Icon=${escaped}`) : `${desktop.replace(/\n*$/u, '\n')}Icon=${escaped}\n`
      const temporary = `${desktopPath}.${process.pid}.tmp`
      await fs.promises.writeFile(temporary, next, { mode: 0o644 })
      await fs.promises.rename(temporary, desktopPath)
      changed = true
    }

    if (changed) {
      const now = new Date()
      await fs.promises.utimes(desktopPath, now, now).catch(() => {})
      await runCommand('gtk-update-icon-cache', ['-f', '-t', '-i', hicolor])
      await runCommand('update-desktop-database', [applications])
      await runCommand('xdg-desktop-menu', ['forceupdate'])
    }
    return changed
  } catch {
    return false
  }
}

const sameFile = (a, b) => path.resolve(String(a || '')).toLowerCase() === path.resolve(String(b || '')).toLowerCase()

function windowsShortcutCandidates({ env, desktopPath }) {
  const appData = env.APPDATA || ''
  const lists = []
  const add = (directory, depth) => {
    if (!directory) return
    let entries = []
    try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isFile() && /\.lnk$/iu.test(entry.name)) lists.push(full)
      else if (entry.isDirectory() && depth > 0 && /fanotes/iu.test(entry.name)) add(full, depth - 1)
    }
  }
  add(desktopPath, 0)
  if (appData) {
    add(path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 1)
    add(path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch'), 0)
    add(path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'), 0)
    add(path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'StartMenu'), 0)
  }
  return lists
}

/**
 * Windows: once per app version, rewrites every shortcut that points at this exe (desktop, Start menu, pinned items) so
 * its icon location is set again, then asks the shell to rebuild its icon cache (ie4uinit -show), the documented way
 * to make Explorer re-read the exe's embedded icon. Returns the number of shortcuts rewritten, or -1 when the version
 * was already handled.
 */
async function refreshWindowsLauncherIcons({ exePath, version, stateFile, env = process.env, desktopPath, shell, runCommand = run } = {}) {
  try {
    if (!exePath || !version || !stateFile || !shell) return -1
    let seen = ''
    try { seen = String(JSON.parse(fs.readFileSync(stateFile, 'utf8')).version || '') } catch { /* first run */ }
    if (seen === version) return -1
    let rewritten = 0
    for (const link of windowsShortcutCandidates({ env, desktopPath })) {
      try {
        const details = shell.readShortcutLink(link)
        if (!details || !sameFile(details.target, exePath)) continue
        if (shell.writeShortcutLink(link, 'update', { icon: exePath, iconIndex: 0 })) rewritten += 1
      } catch { /* a locked or foreign shortcut is skipped */ }
    }
    const system = env.SystemRoot || env.windir || 'C:\\Windows'
    await runCommand(path.join(system, 'System32', 'ie4uinit.exe'), ['-show'])
    fs.mkdirSync(path.dirname(stateFile), { recursive: true })
    fs.writeFileSync(stateFile, JSON.stringify({ version }), 'utf8')
    return rewritten
  } catch {
    return -1
  }
}

module.exports = { refreshLinuxLauncherIcon, refreshWindowsLauncherIcons, windowsShortcutCandidates }
