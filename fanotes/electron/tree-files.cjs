'use strict'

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
  if (!name || name.startsWith('.') || name.startsWith('~$') || name.startsWith('~WRL')) return false
  return !SYSTEM_FILE.test(name) && !UNFINISHED_FILE.test(name)
}

/** The extension of a tree entry as the tree stores it: lower case, no dot, undefined for a name without one. */
const treeExtension = (name) => path.extname(name).slice(1).toLocaleLowerCase('en-US') || undefined

module.exports = { isListedTreeFile, treeExtension }
