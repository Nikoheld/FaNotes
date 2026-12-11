'use strict'

// Opening .fanote files from the OS (docs/FANOTE_FORMAT.md 12) and "Inhalt anzeigen" (decision 0.7), without Electron:
// - launch arguments: `.fanote` paths (plain, file:// URI, relative to the launch folder) and `--show-contents <file>`;
// - where a file lives (inside the vault or not) and the free-name import into the vault root;
// - the read-only extraction of an archive for the file manager;
// - the Linux shared-mime-info registration of the AppImage / tar.gz.
// main.cjs adds the dialogs and the note-open flow around these.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { fileURLToPath } = require('node:url')
const store = require('./fanote-store.cjs')

const EXTENSION = '.fanote'
const MIME_TYPE = 'application/vnd.fasrv.fanote+zip'
const SHOW_CONTENTS_FLAG = '--show-contents'
const CONTENTS_FOLDER = 'FaNotes Inhalt'
const MAX_LAUNCH_FILES = 16
const MAX_IMPORT_ATTEMPTS = 1000
const MIME_FILE_NAME = 'fanotes-fanote.xml'

/**
 * Hooks the desktop lead wires. `flushArchive(archiveAbsolutePath)` must pack the working copy of that archive (if it
 * has one) so "Inhalt anzeigen" shows the saved state; the default does nothing.
 */
const hooks = { flushArchive: async () => {} }
const setFlushArchive = (flush) => { hooks.flushArchive = typeof flush === 'function' ? flush : async () => {} }

/** The shared-mime-info definition (packaging/fanotes-fanote.xml has the same content; the check compares them). */
const MIME_XML = `<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="${MIME_TYPE}">
    <comment>FaNotes note</comment>
    <comment xml:lang="de">FaNotes-Notiz</comment>
    <sub-class-of type="application/zip"/>
    <glob pattern="*.fanote"/>
    <magic priority="60">
      <match type="string" offset="30" value="mimetypeapplication/vnd.fasrv.fanote+zip"/>
    </magic>
  </mime-type>
</mime-info>
`

const isFanoteName = (value) => typeof value === 'string' && value.toLowerCase().endsWith(EXTENSION) && value.length > EXTENSION.length

/** One argument as a file path: strips quotes, decodes file:// URIs, makes relative paths absolute. '' when it is none. */
function pathFromArgument(argument, cwd, accepts = isFanoteName) {
  if (typeof argument !== 'string' || argument.length === 0 || argument.length > 4096 || argument.includes('\0')) return ''
  let value = argument.trim().replace(/^(["'])(.*)\1$/u, '$2')
  // A URL (https://x/a.html, fanotes://...) is not a file; only file:// is turned into a path.
  if (/^[a-z][a-z0-9+.-]+:\/\//iu.test(value) && !/^file:\/\//iu.test(value)) return ''
  if (/^file:\/\//iu.test(value)) {
    try { value = fileURLToPath(value) } catch { return '' }
  }
  if (!accepts(value)) return ''
  if (path.isAbsolute(value)) return path.normalize(value)
  return cwd && path.isAbsolute(cwd) ? path.resolve(cwd, value) : ''
}

/**
 * The files a launch asks for. `--show-contents <file>` (also `--show-contents=<file>`) is an "Inhalt anzeigen" request;
 * every other `.fanote` argument is a plain open. Options, URLs of other kinds and junk are ignored.
 * @returns {{ open: string[], showContents: string[] }}
 */
function parseLaunchArguments(argv, { cwd = '' } = {}) {
  const result = { open: [], showContents: [] }
  if (!Array.isArray(argv)) return result
  let pendingShow = false
  const add = (list, file) => {
    if (!file || list.includes(file) || result.open.length + result.showContents.length >= MAX_LAUNCH_FILES) return
    list.push(file)
  }
  for (const argument of argv) {
    if (typeof argument !== 'string') continue
    if (argument === SHOW_CONTENTS_FLAG) { pendingShow = true; continue }
    if (argument.startsWith(`${SHOW_CONTENTS_FLAG}=`)) {
      add(result.showContents, pathFromArgument(argument.slice(SHOW_CONTENTS_FLAG.length + 1), cwd))
      continue
    }
    if (argument.startsWith('--')) { pendingShow = false; continue }
    const file = pathFromArgument(argument, cwd)
    if (pendingShow) {
      pendingShow = false
      add(result.showContents, file)
    } else {
      add(result.open, file)
    }
  }
  return result
}

const isHtmlName = (value) => typeof value === 'string' && /[^/\\]\.html?$/iu.test(value)

/**
 * Web pages in the launch arguments ("Open with FaNotes" on a .html/.htm file): plain, file:// URI or relative paths.
 * Options and every other argument are ignored. They open in the read-only HTML view (main.cjs handleHtmlLaunch).
 */
function parseHtmlLaunchArguments(argv, { cwd = '' } = {}) {
  const files = []
  if (!Array.isArray(argv)) return files
  for (const argument of argv) {
    if (typeof argument !== 'string' || argument.startsWith('--')) continue
    const file = pathFromArgument(argument, cwd, isHtmlName)
    if (file && !files.includes(file) && files.length < MAX_LAUNCH_FILES) files.push(file)
  }
  return files
}

const comparable = (value, platform) => (platform === 'win32' ? value.toLowerCase() : value)

/**
 * The path of `file` relative to `root` (posix separators) when it lies inside, else null. Both are resolved through
 * symbolic links first, so a link out of the vault is not "inside".
 */
async function relativeInside(root, file, { platform = process.platform, realpath = fsp.realpath } = {}) {
  if (!root || !file) return null
  let realRoot
  let realFile
  try {
    realRoot = await realpath(root)
    realFile = await realpath(file)
  } catch {
    return null
  }
  const relative = path.relative(comparable(realRoot, platform), comparable(realFile, platform))
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  // Report the casing of the real file, not the lowercased comparison form.
  return path.relative(realRoot, realFile).split(path.sep).join('/')
}

/** `A/X.fanote` -> `A/X.<logical extension>` is fanote-layout's job; this is the way back: logical path -> archive path. */
function archivePathForLogical(logical) {
  if (typeof logical !== 'string' || !logical || logical.includes('\0')) return null
  const normalized = logical.split('\\').join('/')
  if (normalized.startsWith('/') || normalized.split('/').some((part) => part === '..' || part === '')) return null
  if (isFanoteName(normalized)) return normalized
  const extension = path.posix.extname(normalized)
  if (!['.md', '.pdf', '.famd', '.story'].includes(extension.toLowerCase())) return null
  return `${normalized.slice(0, -extension.length)}${EXTENSION}`
}

/** A file name safe on Windows and Linux for the stem of an imported or extracted note. */
function safeStem(name, fallback = 'Notiz') {
  const stem = String(name || '')
    .replace(/\.fanote$/iu, '')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/gu, '_')
    .replace(/[. ]+$/u, '')
    .trim()
    .slice(0, 80)
  return stem || fallback
}

/**
 * Copies validated archive bytes into `directory` under a name that is not taken (`Name.fanote`, `Name (2).fanote`, ...).
 * The file is created exclusively, so an existing note is never overwritten, not even by a racing writer.
 * @returns {Promise<string>} the new file's path
 */
async function importIntoDirectory(directory, sourceName, bytes, extension = EXTENSION) {
  const base = path.basename(sourceName)
  const stem = extension === EXTENSION ? safeStem(base) : safeStem(base.slice(0, base.length - path.extname(base).length), 'Seite')
  for (let attempt = 1; attempt <= MAX_IMPORT_ATTEMPTS; attempt += 1) {
    const target = path.join(directory, attempt === 1 ? `${stem}${extension}` : `${stem} (${attempt})${extension}`)
    let handle
    try {
      handle = await fsp.open(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600)
    } catch (error) {
      if (error?.code === 'EEXIST') continue
      throw error
    }
    try {
      await handle.writeFile(bytes)
      await handle.sync()
      await handle.close()
      handle = null
      return target
    } catch (error) {
      if (handle) await handle.close().catch(() => {})
      await fsp.rm(target, { force: true }).catch(() => {})
      throw error
    }
  }
  throw new Error('Es gibt schon zu viele Notizen mit diesem Namen.')
}

/** Makes everything below `directory` removable again (a read-only attribute blocks deletion on Windows). */
async function unlockTree(directory) {
  let entries
  try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch { return }
  await fsp.chmod(directory, 0o755).catch(() => {})
  for (const entry of entries) {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) await unlockTree(target)
    else await fsp.chmod(target, 0o666).catch(() => {})
  }
}

/** The folder of one extraction: `<root>/<name>-<8 hex of the archive path>`. */
function contentsDirectoryFor(root, archivePath) {
  const hash = crypto.createHash('sha256').update(path.resolve(archivePath)).digest('hex').slice(0, 8)
  return path.join(root, `${safeStem(path.basename(archivePath))}-${hash}`)
}

let privateContentsRoot = null

/**
 * The default parent of extractions: a folder that only this user can enter, made by mkdtemp (random name, 0700) once
 * per process and again if a temp cleaner removed it. A fixed name in the shared temp folder could be created first
 * by another local user (as a symlink, or with loose permissions) and redirect or expose the note's content.
 */
async function defaultContentsRoot() {
  if (privateContentsRoot) {
    const info = await fsp.lstat(privateContentsRoot).catch(() => null)
    if (info?.isDirectory() && !info.isSymbolicLink() && (process.platform === 'win32' || (info.mode & 0o077) === 0)) return privateContentsRoot
  }
  privateContentsRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `${CONTENTS_FOLDER}-`))
  await fsp.chmod(privateContentsRoot, 0o700)
  return privateContentsRoot
}

/**
 * Extracts every entry of a validated archive into a fresh read-only folder below `root` (default: a private mkdtemp
 * folder in the temp directory, see defaultContentsRoot). An earlier extraction of the same archive is replaced. Entry names come from the format core
 * (no `..`, absolute paths, devices, backslashes) and are checked again here, so nothing is written outside the folder.
 * @param {{ names: string[], read: (name: string) => Promise<Uint8Array> }} archive
 * @returns {Promise<{ directory: string, files: string[] }>}
 */
async function extractReadOnlyCopy(archive, archivePath, { root = null, assertEntryName = null } = {}) {
  const parent = root ?? await defaultContentsRoot()
  const directory = contentsDirectoryFor(parent, archivePath)
  // Check every name before anything is touched.
  const targets = archive.names.map((name) => {
    if (assertEntryName) assertEntryName(name)
    if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') || name.startsWith('/')) throw new Error('Die Notiz enthält einen ungültigen Eintrag.')
    const target = path.resolve(directory, ...name.split('/'))
    const relative = path.relative(directory, target)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Die Notiz enthält einen Eintrag außerhalb des Zielordners.')
    return { name, target }
  })
  await fsp.mkdir(parent, { recursive: true, mode: 0o700 })
  await unlockTree(directory)
  await fsp.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  await fsp.mkdir(directory, { recursive: true, mode: 0o755 })
  const files = []
  for (const { name, target } of targets) {
    const data = await archive.read(name)
    await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o755 })
    const handle = await fsp.open(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o444)
    try { await handle.writeFile(data) } finally { await handle.close() }
    await fsp.chmod(target, 0o444)
    files.push(target)
  }
  return { directory, files }
}

/**
 * "Inhalt anzeigen": flushes the working copy, validates the archive and extracts a read-only copy.
 * A newer-version (read-only) archive is allowed: it is only a ZIP here.
 */
async function prepareContents(archivePath, { root, flush = hooks.flushArchive } = {}) {
  await flush(archivePath)
  const { archive } = await store.readFanoteFile(archivePath)
  return extractReadOnlyCopy(archive, archivePath, { root, assertEntryName: store.core.assertEntryName })
}

const runQuiet = (command, args) => new Promise((resolve) => {
  try {
    execFile(command, args, { timeout: 15_000, windowsHide: true }, () => resolve())
  } catch {
    resolve()
  }
})

/**
 * Writes the shared-mime-info file of .fanote to `<data home>/mime/packages` when it is missing or changed and runs
 * `update-mime-database` (best effort; a missing tool or an error is ignored). Never throws.
 * @returns {Promise<boolean>} true when the file was (re)written
 */
async function registerLinuxMimeType({ home, dataHome, runCommand = runQuiet } = {}) {
  try {
    const base = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home || '', '.local', 'share')
    if (!path.isAbsolute(base)) return false
    const mimeRoot = path.join(base, 'mime')
    const directory = path.join(mimeRoot, 'packages')
    const target = path.join(directory, MIME_FILE_NAME)
    const existing = await fsp.readFile(target, 'utf8').catch(() => '')
    if (existing === MIME_XML) return false
    await fsp.mkdir(directory, { recursive: true })
    const temporary = `${target}.${process.pid}.tmp`
    await fsp.writeFile(temporary, MIME_XML, { encoding: 'utf8', mode: 0o644 })
    await fsp.rename(temporary, target)
    await runCommand('update-mime-database', [mimeRoot])
    return true
  } catch {
    return false
  }
}

module.exports = {
  CONTENTS_FOLDER,
  EXTENSION,
  MIME_FILE_NAME,
  MIME_TYPE,
  MIME_XML,
  SHOW_CONTENTS_FLAG,
  archivePathForLogical,
  contentsDirectoryFor,
  extractReadOnlyCopy,
  importIntoDirectory,
  prepareContents,
  isFanoteName,
  isHtmlName,
  parseHtmlLaunchArguments,
  parseLaunchArguments,
  registerLinuxMimeType,
  relativeInside,
  safeStem,
  setFlushArchive,
}
