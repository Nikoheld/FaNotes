'use strict'

const { isWindowsAlias, windowsName } = require('./windowsNames.mjs')
const PROTECTED_ENTRY_NAMES = new Set(['.fanotes', '.lernwerk'])
// Win32 reserves these device names with or without an extension (CON.md, NUL.txt).
// COM/LPT also exist with the superscript digits, and CONIN$/CONOUT$ are console handles.
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/iu
const WINDOWS_ILLEGAL_CHARACTERS = /[<>:"|?*]/u
// File systems count bytes (ext4, btrfs: 255). The name may still gain an extension, a " 2" suffix and the `.famd`
// companion, so leave room for those (QA D-38).
const MAX_NAME_BYTES = 230
// Win32 MAX_PATH is 260 including the terminating NUL; `.famd` companions and the save's temporary file
// (`.fanotes-<pid>.<20 hex>.tmp`) next to a note must fit too.
const WINDOWS_PATH_BUDGET = 259 - 16

/**
 * A safe file or folder name from user input. A leading dot is refused (QA D-37): the tree, watcher and sync skip
 * hidden names, so the entry would vanish. Names taken from imported files pass `{ hidden: 'strip' }` and lose the
 * dots instead.
 */
function safeEntryName(value, fallback, { hidden = 'reject', windows = false } = {}) {
  let raw = typeof value === 'string' ? value.trim() : ''
  if (hidden === 'strip') raw = raw.replace(/^[.\s]+/u, '')
  const name = raw || fallback
  if (
    !name ||
    name.length > 180 ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    /[\0-\x1f\x7f]/u.test(name) ||
    PROTECTED_ENTRY_NAMES.has(name.toLocaleLowerCase('en-US'))
  ) {
    throw new Error('Dieser Name ist nicht erlaubt.')
  }
  if (Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) throw new Error('Dieser Name ist zu lang.')
  if (windows && isWindowsAlias(name)) return name
  if (name.startsWith('.')) throw new Error('Namen dürfen nicht mit einem Punkt beginnen, sonst wären sie unsichtbar.')
  if (windows) {
    // A stem can still receive an extension or a numbered suffix. As on
    // other platforms, trim a terminal dot in user input before adding it.
    const mapped = windowsName(name.replace(/[. ]+$/u, ''))
    if (Buffer.byteLength(mapped, 'utf8') > MAX_NAME_BYTES) throw new Error('Dieser Name ist zu lang.')
    return mapped
  }
  const cleaned = name.replace(/[. ]+$/u, '').trim()
  if (
    !cleaned ||
    cleaned === '.' ||
    cleaned === '..' ||
    PROTECTED_ENTRY_NAMES.has(cleaned.toLocaleLowerCase('en-US')) ||
    WINDOWS_ILLEGAL_CHARACTERS.test(cleaned) ||
    WINDOWS_DEVICE_NAME.test(cleaned.split('.')[0].trim())
  ) {
    throw new Error('Dieser Name ist nicht erlaubt.')
  }
  return cleaned
}

/**
 * True when Windows cannot hold a file or folder with this name: an illegal character (a colon even
 * opens an NTFS alternate data stream, `C:x` is a drive-relative path), a reserved device name with or
 * without extension, or a trailing dot or space (Win32 silently strips them, so two names collide).
 */
function isWindowsUnsafeSegment(segment) {
  if (typeof segment !== 'string' || !segment) return true
  return WINDOWS_ILLEGAL_CHARACTERS.test(segment)
    || /[\0-\x1f]/u.test(segment)
    || /[. ]$/u.test(segment)
    || WINDOWS_DEVICE_NAME.test(segment.split('.')[0].trim())
}

/**
 * True for a Windows 8.3 short name such as `FANOTE~1`: it can address `.fanotes` without naming it (QA D-39).
 * The local MCP vault refuses the same pattern.
 */
function isWindowsShortAlias(segment) {
  return typeof segment === 'string' && /~\d/u.test(segment)
}

/** True when `absolutePath` (a note, folder or rename target) would leave Windows no room for its companions. */
function exceedsWindowsPathBudget(absolutePath, platform = process.platform) {
  return platform === 'win32' && typeof absolutePath === 'string' && absolutePath.length > WINDOWS_PATH_BUDGET
}

/** Same for a slash-separated vault path. */
function isWindowsUnsafePath(logicalPath) {
  return String(logicalPath).split('/').some(isWindowsUnsafeSegment)
}

/** Path equality for the platform's file system: NTFS ignores case. */
function samePhysicalPath(left, right, platform = process.platform) {
  const pathModule = platform === 'win32' ? require('node:path').win32 : require('node:path').posix
  const a = pathModule.resolve(left)
  const b = pathModule.resolve(right)
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

module.exports = {
  MAX_NAME_BYTES,
  PROTECTED_ENTRY_NAMES,
  WINDOWS_DEVICE_NAME,
  exceedsWindowsPathBudget,
  isWindowsShortAlias,
  isWindowsUnsafePath,
  isWindowsUnsafeSegment,
  samePhysicalPath,
  safeEntryName,
}
