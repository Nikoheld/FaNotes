'use strict'

// Is a folder inside a cloud-synced location (OneDrive, Dropbox, Nextcloud, Google Drive, iCloud, ...)?
// The system-search sidecars are plain text; they must never be uploaded by a sync client, also not for
// users who keep their notes end-to-end encrypted. Detection is best effort and layered:
//   1. folder names on the path (OneDrive, OneDrive - Company, Dropbox, Nextcloud, Google Drive, iCloud Drive, ...),
//   2. Windows: the OneDrive* environment variables, the OneDrive account roots and the "Documents" shell folder
//      from the registry (Known Folder Move can redirect Documents to a folder of any name),
//   3. markers the sync clients leave in their root (.dropbox, .stfolder, .nextcloudsync.log, .sync_*.db, ...),
//   4. macOS/Linux sync locations (Library/CloudStorage, Mobile Documents, gvfs cloud mounts).
// Every environment input is injectable so the checks run on any platform.

const fs = require('node:fs')
const path = require('node:path')

const NAME_RULES = [
  [/^onedrive(?:[\s\-_.(].*)?$/iu, 'OneDrive'],
  [/^dropbox(?:[\s\-_.(].*)?$/iu, 'Dropbox'],
  [/^(?:nextcloud|owncloud)(?:[\s\-_.(].*)?$/iu, 'Nextcloud'],
  [/^(?:google ?drive|googledrive|google-drive|gdrive|my drive|meine ablage)(?:[\s\-_.(].*)?$/iu, 'Google Drive'],
  [/^(?:icloud ?drive|iclouddrive|mobile documents|com~apple~clouddocs)$/iu, 'iCloud'],
  [/^(?:pcloud ?drive|pclouddrive|mega|megasync|box|box sync|tresorit|protondrive|proton drive|seafile|yandexdisk|yandex\.disk)$/iu, 'Cloud'],
]
const MARKER_FILES = [
  ['.dropbox', 'Dropbox'], ['.dropbox.cache', 'Dropbox'],
  ['.nextcloudsync.log', 'Nextcloud'], ['.owncloudsync.log', 'Nextcloud'],
  ['.stfolder', 'Syncthing'],
  ['.tmp.driveupload', 'Google Drive'], ['.tmp.drivedownload', 'Google Drive'],
  ['.pcloud', 'pCloud'],
]
const MARKER_PATTERNS = [[/^\.?_?sync_[0-9a-f]{8,}\.db(?:-wal|-shm)?$/iu, 'Nextcloud']]
const MOUNT_PATTERN = /[\\/]gvfs[\\/](?:google-drive|onedrive|owncloud|nextcloud|dav)/iu
const MAC_PATTERN = /[\\/]library[\\/](?:cloudstorage|mobile documents)(?:[\\/]|$)/iu

const pathApi = (platform) => (platform === 'win32' ? path.win32 : path.posix)

/** True when `child` is `root` or inside it. Case-insensitive on Windows. */
function isInside(api, child, root, caseless) {
  if (!root) return false
  const norm = (value) => {
    const resolved = api.resolve(value)
    return caseless ? resolved.toLowerCase() : resolved
  }
  const a = norm(child)
  const b = norm(root)
  if (b === norm(api.parse(api.resolve(root)).root)) return false
  return a === b || a.startsWith(b.endsWith(api.sep) ? b : `${b}${api.sep}`)
}

/** Windows: the OneDrive roots named by the environment (OneDrive, OneDriveConsumer, OneDriveCommercial, ...). */
function windowsEnvRoots(env) {
  const roots = []
  for (const [key, value] of Object.entries(env ?? {})) {
    if (/^onedrive/iu.test(key) && typeof value === 'string' && value.trim()) roots.push({ path: value.trim(), name: 'OneDrive' })
  }
  return roots
}

/** Windows: reads the OneDrive account roots and the Documents shell folder; never throws. */
function readWindowsSyncRoots(execFileSync = require('node:child_process').execFileSync) {
  const roots = []
  const query = (args) => {
    try { return String(execFileSync('reg.exe', ['query', ...args], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })) } catch { return '' }
  }
  const expand = (text) => text.replace(/%([^%]+)%/gu, (whole, name) => process.env[name] ?? whole)
  for (const line of query(['HKCU\\Software\\Microsoft\\OneDrive\\Accounts', '/s', '/v', 'UserFolder']).split(/\r?\n/u)) {
    const match = /^\s*UserFolder\s+REG_\w+\s+(.+?)\s*$/u.exec(line)
    if (match) roots.push(expand(match[1]))
  }
  // Documents redirected by Known Folder Move: only a redirection into a OneDrive root is a cloud folder,
  // which the roots above already cover; an unexpanded %OneDrive% in the raw value is the same signal.
  for (const line of query(['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', 'Personal']).split(/\r?\n/u)) {
    const match = /^\s*Personal\s+REG_\w+\s+(.+?)\s*$/u.exec(line)
    if (match && /onedrive/iu.test(match[1])) roots.push(expand(match[1]))
  }
  return roots
}

/**
 * The provider name when `dir` (or a folder above it) is cloud-synced, otherwise ''.
 * @param {string} dir
 * @param {{ platform?: string, env?: object, home?: string, syncRoots?: string[], exists?: (p: string) => boolean,
 *   readdir?: (p: string) => string[], realpath?: (p: string) => string }} [options]
 */
function detectCloudFolder(dir, options = {}) {
  if (typeof dir !== 'string' || !dir) return ''
  const platform = options.platform ?? process.platform
  const api = pathApi(platform)
  const caseless = platform === 'win32'
  const exists = options.exists ?? ((p) => fs.existsSync(p))
  const readdir = options.readdir ?? ((p) => fs.readdirSync(p))
  const realpath = options.realpath ?? ((p) => fs.realpathSync(p))
  const candidates = [api.resolve(dir)]
  // The nearest existing ancestor, resolved through symlinks (a link from ~/Documents into a Dropbox folder).
  for (let probe = candidates[0]; ; probe = api.dirname(probe)) {
    let real = ''
    try { real = realpath(probe) } catch { real = '' }
    if (real) { if (!candidates.includes(real)) candidates.push(real); break }
    if (api.dirname(probe) === probe) break
  }
  const roots = [...windowsEnvRoots(options.env ?? process.env), ...(options.syncRoots ?? []).map((root) => ({ path: root, name: /onedrive/iu.test(root) ? 'OneDrive' : 'Cloud' }))]
  for (const candidate of candidates) {
    if (MOUNT_PATTERN.test(candidate) || MAC_PATTERN.test(candidate)) return MAC_PATTERN.test(candidate) ? 'iCloud' : 'Cloud'
    for (const root of roots) if (isInside(api, candidate, root.path, caseless)) return root.name
    const parts = candidate.split(/[\\/]+/u).filter(Boolean)
    for (const part of parts) for (const [pattern, name] of NAME_RULES) if (pattern.test(part)) return name
    // Markers the sync clients leave in their root folder, anywhere above (or in) the folder.
    for (let probe = candidate; ; probe = api.dirname(probe)) {
      const parent = api.dirname(probe)
      const isRoot = parent === probe
      if (!isRoot) {
        for (const [marker, name] of MARKER_FILES) if (exists(api.join(probe, marker))) return name
        if (api.dirname(parent) !== parent) {
          let names = []
          try { names = readdir(probe) } catch { names = [] }
          for (const name of names) for (const [pattern, provider] of MARKER_PATTERNS) if (pattern.test(name)) return provider
        }
      }
      if (isRoot) break
    }
  }
  return ''
}

module.exports = { detectCloudFolder, isInside, readWindowsSyncRoots, windowsEnvRoots }
