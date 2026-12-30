'use strict'

const { hiddenEntry } = require('./windowsNames.mjs')
const path = require('node:path')

/** Index files of operating systems and files another program is still writing. Never a document of the user. */
const SYSTEM_FILE = /^(?:thumbs\.db|desktop\.ini|icon\r)$/iu
const UNFINISHED_FILE = /(?:\.tmp|\.part|\.partial|\.crdownload|~)$/iu

/**
 * Which files of the vault stand in the file tree: every file the user put there, whatever its type. A file a phone
 * uploaded (a photo in HEIC, a ZIP, a text file, one without an extension) has to be visible on the laptop even when FaNotes
 * cannot open it; left out, it looked as if the upload had never arrived. Hidden files, the lock and temporary files of
 * other programs and the system's own index files stay out, as they do in the sync (`isSyncablePath`).
 */
function isListedTreeFile(name) {
  if (!name || hiddenEntry(name) || name.startsWith('~$') || name.startsWith('~WRL')) return false
  return !SYSTEM_FILE.test(name) && !UNFINISHED_FILE.test(name)
}

/** The extension of a tree entry as the tree stores it: lower case, no dot, undefined for a name without one. */
const treeExtension = (name) => path.extname(name).slice(1).toLocaleLowerCase('en-US') || undefined

/**
 * Types that only ever hold content and may go to the system's default app. Everything else (programs, scripts, shortcuts, disk
 * images, Office files with macros, SVG, an unknown type, no extension) may run code: the file can have come from another device,
 * so it is only shown in the file manager. An allow list, because no list of dangerous types is complete.
 */
const OPENS_OUTSIDE = new Set([
  '.txt', '.csv', '.tsv', '.log', '.ics', '.vcf', '.epub', '.pages', '.numbers', '.key',
  '.zip', '.7z', '.rar', '.tar', '.gz', '.tgz',
  '.heic', '.heif', '.avif', '.bmp', '.tif', '.tiff',
  '.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.3gp',
])
const opensOutside = (name) => OPENS_OUTSIDE.has(path.extname(String(name)).toLocaleLowerCase('en-US'))

/**
 * Opens one vault file (`target`: its resolved absolute path) outside FaNotes: `opened` in its default app, or `revealed` in the
 * file manager when its type may run code or no app took it.
 */
async function openFileOutside(target, { shell, lstat }) {
  const info = await lstat(target)
  if (!info.isFile()) throw new Error('Die Datei wurde nicht gefunden.')
  if (opensOutside(target) && !await shell.openPath(target)) return 'opened'
  shell.showItemInFolder(target)
  return 'revealed'
}

module.exports = { isListedTreeFile, openFileOutside, opensOutside, treeExtension }
