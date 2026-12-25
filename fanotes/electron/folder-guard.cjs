'use strict'
// Folders inside a vault or a linked folder are made below its root, never the root itself. When a drive is unplugged or
// the vault folder is moved away, `mkdir -p` for some small file (a history entry was enough) puts a new, almost empty vault
// in its place: the next writes succeed there, FaNotes counts the text as saved, and the real vault is hidden.
// main.cjs names every root it opens; folders outside all of them (FaNotes' own data) are made as usual.
const fsp = require('node:fs/promises')
const path = require('node:path')
const { isSameAfterReconnect, isStillFolder, showsEntries } = require('./entry-presence.cjs')

/** Root folder -> gives its identity from when it held something (entry-presence.cjs), or null when none is known. */
const roots = new Map()

function guardRoot(root, identity = () => null) {
  if (typeof root === 'string' && root) roots.set(path.resolve(root), identity)
}

const awayError = (root) => Object.assign(new Error(`ENOENT: Der Ordner ist nicht erreichbar: ${root}`), { code: 'ENOENT' })

/**
 * Whether the folder is there and not only the empty mount point its drive left behind: that is another folder than the
 * one that held something. Another folder that shows entries is a vault put back or mounted anew. In doubt it is there:
 * nobody is to be locked out of a healthy vault. An empty one that is another folder is refused until the vault is opened
 * again (or FaNotes starts again), which records it anew.
 */
async function rootIsThere(root, recorded = null, platform = process.platform) {
  const info = await fsp.lstat(root).catch(() => null)
  if (!info?.isDirectory()) return false
  // Windows takes the whole drive letter away with a drive; no empty folder stays, and folder numbers there may change.
  if (!recorded || platform === 'win32') return true
  if (await isStillFolder(recorded, root) || await isSameAfterReconnect(recorded, root)) return true
  return showsEntries(await fsp.readdir(root).catch(() => []))
}

/** The innermost known root that is, or holds, this folder. */
function rootOf(directory) {
  let found = null
  for (const root of roots.keys()) {
    const inside = directory === root || directory.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
    if (inside && (!found || root.length > found.length)) found = root
  }
  return found
}

/** `fsp.mkdir(directory, { recursive: true })` that throws ENOENT when the vault or linked folder around it is away. */
async function makeFolders(directory, { mode } = {}) {
  const target = path.resolve(directory)
  const root = rootOf(target)
  if (!root) { await fsp.mkdir(target, { recursive: true, ...(mode === undefined ? {} : { mode }) }); return }
  if (!await rootIsThere(root, roots.get(root)())) throw awayError(root)
  let cursor = root
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment)
    // Without `recursive`: a root that goes away just now is not made again either.
    await fsp.mkdir(cursor, mode === undefined ? undefined : { mode }).catch((error) => { if (error?.code !== 'EEXIST') throw error })
  }
}

module.exports = { awayError, guardRoot, makeFolders, rootIsThere }
