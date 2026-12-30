'use strict'

const { hiddenEntry } = require('./windowsNames.mjs')

// The importer for old-format notes (docs/FANOTE_FORMAT.md 11.6): loose .md/.markdown, .famd, .pdf (+ .famd) and
// .story folders found in a vault become .fanote archives. It is the one reader of loose notes that stays for a few
// stables after the conversion (fanote-convert.cjs) is gone; that file takes its helpers from here.
// Plain Node, no Electron: previews, note locks, busy notes and the linked folders are injected.
//
// Safety (owner, absolute: never lose a note or ink). Per note, in this order:
//   1. every original is backed up in .fanotes/legacy-backup/<import id>/<path> (a compared copy);
//   2. the archive is written under a free name (never over a file), read back from disk and every entry compared;
//   3. every original is hashed again, set aside by a rename, hashed once more, and only then removed. One that
//      changed or is locked puts the whole note back: a note is never left half imported.
// No journal decides anything: the files are the state. A killed run leaves the originals, or a verified archive
// beside some of them, and the next run recognises originals an archive already holds. The log in the backup folder
// only answers "did the importer remove this file?" for the sync.
//
// Names depend only on the files, never on this device, its clock or its time zone, so two devices that import the
// same vault write the same names with the same content, which the sync takes for one note (8.3). See `targetFor`.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { makeFolders } = require('./folder-guard.cjs')
const store = require('./fanote-store.cjs')
const { famdClosed, famdOwner, readFamdFacts, saysPdf, typedText } = require('./famdOwner.mjs')
const layout = require('./fanote-layout.cjs')
const { ALIASES_PATH, UNREADABLE, assertReadable, claimAlias, dropAliases, isConflictCopy } = require('./fanote-aliases.cjs')
const { containsHandwriting, planCompanion, sameTyped } = require('./fanote-companion.cjs')
const { renameWithRetry } = require('./fs-retry.cjs')
const { fileMark } = require('./share-source.cjs')

const { core } = store
const INTERNAL = '.fanotes'
/** The journal of the conversion (fanote-convert.cjs). The importer reads it and adds its finished imports (undo). */
const JOURNAL_PATH = `${INTERNAL}/fanote-migration.json`
const BACKUP_ROOT = `${INTERNAL}/legacy-backup`
const BACKUP_INFO = '.backup-info.json'
/** Received shares. Shares stay in the legacy format in v1 (docs/FANOTE_FORMAT.md 9): never converted. */
const SHARED_INBOX = 'Mit mir geteilt'

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const sleepTick = () => new Promise((resolve) => { setImmediate(resolve) })
const abs = (root, relative) => path.join(root, ...relative.split('/'))
const fold = (value) => value.normalize('NFC').toLowerCase()
const errorOf = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra)
/**
 * Only this says that a file is not there (a name too long for the drive cannot be one either). Any other error is one of
 * the drive (a share that does not answer, a file another computer holds, no permission) and says nothing about the
 * file: whoever decides something with it throws, the note stays as it is and is looked at again later.
 */
const MISSING = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'])
const unlessMissing = (value) => (error) => { if (MISSING.has(error?.code)) return value; throw error }
/** An error of the drive, as opposed to one about the content of a file (FanoteError, a syntax error). */
const isDriveError = (error) => /^E[A-Z0-9]+$/u.test(error?.code ?? '') && !MISSING.has(error.code)
/** For content that may be damaged or not there: `value` then, but the drive's own errors are thrown. */
const unlessDrive = (value) => (error) => { if (isDriveError(error)) throw error; return value }
/**
 * Any error of a file access. For a file that a listing named, or that was there a moment ago, "not there" says as little
 * as the others: the folder of a share can be away for a moment. It is no damaged file and no missing one.
 */
const isFileError = (error) => isDriveError(error) || MISSING.has(error?.code)
/** For the content of such a file: `value` when it is damaged. */
const ifDamaged = (value) => (error) => { if (isFileError(error)) throw error; return value }
const exists = (target) => fsp.lstat(target).then(() => true, unlessMissing(false))
const statIfThere = (target) => fsp.lstat(target).catch(unlessMissing(null))
/** '' for a file that is not there. */
const textOf = (file) => fsp.readFile(file, 'utf8').catch(unlessMissing(''))
/** The summary of an archive that is there (`error`: damaged). */
const peekSure = async (file) => {
  const summary = await store.peekFanote(file)
  if (isFileError({ code: summary.error })) throw errorOf(summary.error, `${summary.error}: ${file}`, { syscall: 'read' })
  return summary
}

// ── Linked folders ("Ordnerpfad", folder-locations.cjs) ─────────────────────────────────────────────────────────
// A vault folder can live elsewhere on disk. Every note path here is logical (`Physik/Kraft.md`), as in the tree and
// in sync; the locator maps it to the file on disk: inside a linked folder, the first of its locations that has the
// file, else the location of a sibling (`near`, so an archive is written next to its legacy files), else the first
// location. The folder of the same name inside the vault root is hidden by the link (the tree and sync skip it) and
// is never read or written. A linked folder with a location that is not reachable (an unplugged drive) is offline:
// nothing under it is converted, converted back or written until every location is back.

const insideDir = (base, candidate) => {
  const relative = path.relative(base, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

const createLocator = async (root, rawMap = {}) => {
  const linked = {}
  const offline = []
  for (const [folder, locations] of Object.entries(rawMap || {})) {
    const key = String(folder || '').replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
    if (!key || key === INTERNAL || key.startsWith(`${INTERNAL}/`) || key.split('/').includes('..')) continue
    const list = (Array.isArray(locations) ? locations : []).filter((entry) => typeof entry === 'string' && path.isAbsolute(entry)).map((entry) => path.resolve(entry))
    if (!list.length) continue
    linked[key] = list
    for (const location of list) {
      const info = await fsp.lstat(location).catch(() => null)
      if (!info || !info.isDirectory() || info.isSymbolicLink()) { offline.push(key); break }
    }
  }
  const keys = Object.keys(linked)
  const prefixOf = (relative) => {
    let best = null
    for (const key of keys) if ((relative === key || relative.startsWith(`${key}/`)) && (!best || key.length > best.length)) best = key
    return best
  }
  const candidates = (relative) => {
    const key = relative ? prefixOf(relative) : null
    if (!key) return [abs(root, relative)]
    const rest = relative === key ? [] : relative.slice(key.length + 1).split('/')
    return linked[key].map((base) => path.join(base, ...rest))
  }
  return {
    linked,
    offline,
    /** The locations of a logical folder that is linked itself, or null. */
    exact: (relative) => linked[relative] ?? null,
    /** True when `relative` lies in a linked folder that is offline now. */
    offlineUnder: (relative) => offline.some((key) => relative === key || relative.startsWith(`${key}/`)),
    /** True when `relative` lies in a linked folder (its vault-root twin is hidden). */
    isLinked: (relative) => Boolean(prefixOf(relative)),
    /** Every location a logical path can have on disk (one outside linked folders). */
    candidates,
    physical: async (relative, near = null) => {
      const list = candidates(relative)
      if (list.length === 1) return list[0]
      for (const candidate of list) if (await exists(candidate)) return candidate
      if (near && prefixOf(near) === prefixOf(relative)) {
        const siblings = candidates(near)
        for (let index = 0; index < siblings.length; index += 1) if (await exists(siblings[index])) return list[index]
      }
      return list[0]
    },
  }
}

/** Names that are never notes: hidden files, lock files, temp files. */
const skippedName = (name) => hiddenEntry(name) || name.startsWith('~$') || /\.(?:tmp|part|crdownload|lock)$/iu.test(name) || name.endsWith('~')

const newMigrationId = () => crypto.randomBytes(16).toString('hex')

/** Normalized folder or note prefixes (`A/B`), from the renderer's list of shared roots. */
const normalizePrefixes = (list) => [SHARED_INBOX, ...(Array.isArray(list) ? list : [])]
  .map((value) => String(value || '').replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, ''))
  .filter((value) => value && !value.split('/').includes('..'))
/** True when `relative` is a prefix itself or lies under one. A shared note `A/X.md` also covers its family `A/X.*`. */
const underPrefix = (relative, prefixes) => prefixes.some((prefix) => {
  if (relative === prefix || relative.startsWith(`${prefix}/`)) return true
  const note = /^(.*)\.(?:md|markdown|famd|pdf|story)$/iu.exec(prefix)
  if (!note) return false
  const stem = note[1]
  return relative === `${stem}.md` || relative === `${stem}.markdown` || relative === `${stem}.famd` || relative === `${stem}.pdf` || relative === `${stem}.story` || relative.startsWith(`${stem}.story/`)
})

// ── Atomic JSON (journal, aliases) ───────────────────────────────────────────────────────────────────────────────

const writeJsonAtomic = async (target, value, { makeFolder = true } = {}) => {
  if (makeFolder) await makeFolders(path.dirname(target))
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  const handle = await fsp.open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(JSON.stringify(value))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameWithRetry(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * What a missing file means: 'file' (its folder is there and does not list it) or 'folder' (that is not there either: deleted,
 * renamed, or a share that is away). Throws when the folder does list it: then it only cannot be read now.
 */
const missingWhat = async (target) => {
  const names = await fsp.readdir(path.dirname(target)).catch(unlessMissing(null))
  if (names?.includes(path.basename(target))) throw errorOf('EAGAIN', `${target} cannot be read now`)
  return names ? 'file' : 'folder'
}

/** Which folder this path is now: under a share that went away, the empty mount folder of the same name is another one. */
const folderIdOf = (directory) => fsp.stat(directory, { bigint: true }).then(({ dev, ino }) => `${dev}:${ino}`, unlessMissing(null))

const readJson = async (target) => {
  let text
  for (let tries = 3; text === undefined; tries -= 1) {
    try { text = await fsp.readFile(target, 'utf8') } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      // Without its journal a vault looks as if nothing had ever been converted: the folder has to say so too. Another
      // program can have written its first one between the two looks: then it is read now.
      try { await missingWhat(target); return null } catch (listed) { if (listed.code !== 'EAGAIN' || tries <= 1) throw listed }
    }
  }
  try { return JSON.parse(text) } catch {
    // A damaged journal must not block the vault: keep it aside and plan again (existing archives are re-adopted).
    await fsp.rename(target, `${target}.damaged-${Date.now()}`).catch(() => {})
    return null
  }
}

// ── Scan ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const statOf = (info) => ({ size: info.size, mtimeMs: Math.floor(info.mtimeMs), birthtimeMs: Math.floor(info.birthtimeMs || 0) })

/**
 * `.fanotes-<pid>.<hex>.tmp` (store.writeFanoteFile): left behind by a killed writer. Its process number says nothing: on
 * a share the writer can be another computer that is in the middle of a save. So only the age counts, by both times (a
 * copy gets the old time of its source), and a day of it, since the clock of a server can be hours off.
 */
const STALE_TEMP = /^\.fanotes-\d+\.[0-9a-f]{20}\.tmp$/u
const STALE_TEMP_MS = 24 * 3_600_000
const sweepStaleTemp = async (target) => {
  const info = await fsp.lstat(target).catch(() => null)
  if (info?.isFile() && Date.now() - Math.max(info.mtimeMs, info.ctimeMs) > STALE_TEMP_MS) await fsp.unlink(target).catch(() => {})
}

/**
 * The user asks for the new format while an undo is not finished (a note could not go back): the undo is given up. What
 * went back counts as converted back, what did not is an archive as before, and "convert back" can be asked for again.
 * Changes the data of the conversion's journal; returns whether it has to be written.
 */
const giveUpUndo = (data, now) => {
  const open = Object.values(data?.migrations ?? {}).filter((run) => run.revertStartedAt && !run.revertedAt)
  for (const run of open) {
    delete run.revertStartedAt
    run.revertGivenUpAt = new Date(now).toISOString()
  }
  if (open.length) for (const item of data.items ?? []) delete item.folderMissing
  return open.length > 0
}

/** Every file of the `.story` folder `relative` at `absolute`, in a stable order. Throws when the drive does not say. */
const storyFiles = async (absolute, relative) => {
  const list = []
  const walk = async (absDir, relDir, prefix) => {
    let entries
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }) } catch (error) { return unlessMissing(undefined)(error) }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (/\.tmp$/iu.test(entry.name) || entry.name.startsWith('~$')) continue
      const child = `${relDir}/${entry.name}`
      if (entry.isDirectory()) await walk(path.join(absDir, entry.name), child, `${prefix}${entry.name}/`)
      else if (entry.isFile()) {
        const info = await statIfThere(path.join(absDir, entry.name))
        if (info?.isFile()) list.push({ path: child, entry: `${prefix}${entry.name}`, ...statOf(info) })
      }
    }
  }
  await walk(absolute, relative, '')
  return list
}

/**
 * Walks the vault as the tree and sync see it. The optional folder list prunes only the import watcher's targeted
 * pass; `pdfSide` additionally admits that internal subtree. Default calls retain the original full walk.
 * `unreadable`: what the drive did not tell, path -> error code. A folder: what is in it is not known. A file or a
 * project: it is listed (`files` with size 0, `stories` without files), so nothing is decided as if it were not there.
 */
const scanVault = async (root, locator = null, options = {}) => {
  const loc = locator || await createLocator(root, {})
  const onlyFolders = Array.isArray(options.folders) ? [...new Set(options.folders.filter((folder) => typeof folder === 'string'))] : null
  const targets = new Set(onlyFolders ?? [])
  const needed = new Set()
  if (onlyFolders) for (const folder of onlyFolders) {
    const parts = folder.split('/').filter(Boolean)
    for (let length = 1; length <= parts.length; length += 1) needed.add(parts.slice(0, length).join('/'))
  }
  const limited = onlyFolders !== null
  const listsFiles = (relative) => !limited || targets.has(relative)
  const files = new Map()
  const stories = new Map()
  const archives = new Set()
  const directories = new Set()
  const unreadable = new Map()
  /** Notes found in two locations of one linked folder: the first location wins, as in the tree. */
  const duplicates = []
  const walkDir = async (relDir, parentDirectories) => {
    if (relDir && loc.offlineUnder(relDir)) return
    const sources = (relDir && loc.exact(relDir)) || parentDirectories
    const subdirs = new Map()
    for (const directory of sources) {
      let entries
      try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch (error) {
        if (limited) throw new Error(`Cannot list ${relDir || '/'}`)
        if (isDriveError(error)) {
          if (!relDir) throw error // the vault itself: nothing is known
          unreadable.set(relDir, error.code)
        }
        continue
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        const relative = relDir ? `${relDir}/${entry.name}` : entry.name
        const absolute = path.join(directory, entry.name)
        if (entry.isFile() && STALE_TEMP.test(entry.name)) { await sweepStaleTemp(absolute); continue }
        const pdfSideRoot = options.pdfSide === true && entry.isDirectory() && (relative === INTERNAL || relative === `${INTERNAL}/pdf-side`)
        if (options.pdfSide === true && relDir === INTERNAL && (!entry.isDirectory() || entry.name !== 'pdf-side')) continue
        if (skippedName(entry.name) && !pdfSideRoot) continue
        if (entry.isDirectory()) {
          directories.add(relative)
          if (/\.story$/iu.test(entry.name) && entry.name.length > '.story'.length) {
            if (!listsFiles(relative)) continue
            // The first location that has it, as in the tree.
            if (stories.has(relative) || files.has(relative)) { duplicates.push(relative); continue }
            stories.set(relative, await storyFiles(absolute, relative).catch((error) => { unreadable.set(relative, error.code); return [] }))
          } else {
            if (!subdirs.has(entry.name)) subdirs.set(entry.name, [])
            subdirs.get(entry.name).push(absolute)
          }
        } else if (entry.isFile() && listsFiles(relDir)) {
          if (files.has(relative) || archives.has(relative)) { duplicates.push(relative); continue }
          if (layout.isFanotePath(relative)) { archives.add(relative); continue }
          const lower = entry.name.toLowerCase()
          if (!/\.(?:md|markdown|famd|pdf)$/u.test(lower)) continue
          let info
          try { info = await statIfThere(absolute) } catch (error) {
            unreadable.set(relative, error.code)
            files.set(relative, { size: 0, mtimeMs: 0, birthtimeMs: 0 })
            continue
          }
          if (info?.isFile()) files.set(relative, statOf(info))
        }
      }
    }
    for (const [name, list] of subdirs) {
      const relative = relDir ? `${relDir}/${name}` : name
      if (!limited || needed.has(relative)) await walkDir(relative, list)
    }
  }
  await walkDir('', [root])
  return { files, stories, archives, duplicates, directories, unreadable }
}

/** Physical import candidates, including companions the UI tree hides and PDF side pages, but never other internals. */
const scanImportCandidates = async (root, locator = null, folders = null) => {
  // Return before any candidate walk: the watcher will make exactly one full fallback scan for a story-inner event.
  if (Array.isArray(folders) && folders.some((folder) => /\.story\//iu.test(folder))) return null
  const scan = await scanVault(root, locator, { folders, pdfSide: true })
  const entries = new Map()
  for (const relative of scan.directories) entries.set(relative, { name: path.posix.basename(relative), relativePath: relative, kind: 'folder', children: [] })
  const candidateFile = (relative, info) => {
    if (relative.startsWith(`${INTERNAL}/`) && !(relative.startsWith(layout.PDF_SIDE_PREFIX) && /\.pdf\.famd$/iu.test(relative))) return
    entries.set(relative, { name: path.posix.basename(relative), relativePath: relative, kind: 'file', modifiedAt: String(info.mtimeMs), size: info.size })
  }
  for (const [relative, info] of scan.files) candidateFile(relative, info)
  for (const files of scan.stories.values()) for (const info of files) candidateFile(info.path, info)
  return [...entries.values()].sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
}

/** Shallow direct-child listings for a targeted pass; null forces the watcher's full scan. */
const importCandidateFolders = (entries, folders) => {
  if (!Array.isArray(entries) || folders.some((folder) => /\.story\//iu.test(folder))) return null
  const listed = new Map()
  for (const folder of folders) {
    // Only an encountered exact name may be empty; case-varied events must force a full scan.
    if (folder && !entries.some((entry) => entry.kind === 'folder' && entry.relativePath === folder)) return null
    const prefix = folder ? `${folder}/` : ''
    listed.set(folder, entries.filter((entry) => {
      if (!entry.relativePath.startsWith(prefix)) return false
      const rest = entry.relativePath.slice(prefix.length)
      return Boolean(rest) && !rest.includes('/')
    }))
  }
  return listed
}

const listDirFiles = async (root, relDir) => {
  const entries = await fsp.readdir(abs(root, relDir), { withFileTypes: true }).catch(unlessMissing([]))
  const result = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || /\.tmp$/iu.test(entry.name)) continue
    const info = await statIfThere(abs(root, `${relDir}/${entry.name}`))
    if (info?.isFile()) result.push({ name: entry.name, path: `${relDir}/${entry.name}`, ...statOf(info) })
  }
  return result.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** What the apps write in `.fanotes/worksheets/` and `.fanotes/assets/` for one id. */
const ID_FILES = { worksheets: ['.json', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.html'], assets: ['.json', '.png'] }
/** The first file of `ids` in one of these folders that is not in `known`. Asked by name: the folder can hold thousands of other notes' files. */
const newFileOfIds = async (root, folder, ids, known) => {
  for (const id of ids) {
    for (const extension of ID_FILES[folder]) {
      const relative = `${INTERNAL}/${folder}/${id}${extension}`
      if (!known.has(relative) && (await statIfThere(abs(root, relative)))?.isFile()) return relative
    }
  }
  return null
}

const idOfFile = (name) => name.slice(0, name.includes('.') ? name.indexOf('.') : name.length)
const indexById = (list) => {
  const map = new Map()
  for (const file of list) {
    const id = idOfFile(file.name)
    if (!map.has(id)) map.set(id, [])
    map.get(id).push(file)
  }
  return map
}

// ── Plan ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const splitStem = (relative) => {
  const { dir, name } = layout.splitPath(relative)
  const dot = name.lastIndexOf('.')
  return { dir, name, stem: name.slice(0, dot), extension: name.slice(dot) }
}

/** Does the companion's prose mirror this markdown note? Decides which of X.md / X.pdf keeps the shared X.famd. */
const famdMirrorsMarkdown = (famdText, markdownText) => {
  try {
    // Only the text in front counts: handwriting that cannot be read does not take the file from its note.
    const { stripFamdPayload } = require('./famd.cjs')
    const body = stripFamdPayload(famdText).replace(/\r\n/gu, '\n').trim()
    return body.length > 0 && body === String(markdownText).replace(/\r\n/gu, '\n').trim()
  } catch {
    return false
  }
}

/** Whether the handwriting is that of the typed note X.fanote beside it: of this text, or the drawing the note points at (11.6). */
const ofTextArchive = async (loc, famdPath, famdText, archives) => {
  const { dir, stem } = splitStem(famdPath)
  const name = layout.archivePathForStem(dir, stem)
  const file = await loc.physical(name)
  if (!await exists(file)) {
    if (archives?.has(name)) throw errorOf('ENOENT', `${name} is not there now`)
    return false
  }
  if ((await peekSure(file)).kind !== 'markdown') return false
  try {
    const text = Buffer.from(await (await store.readFanoteFile(file)).archive.read(layout.ENTRY.noteMd)).toString('utf8')
    if (famdMirrorsMarkdown(famdText, text)) return true
    const id = require('./famd.cjs').parseFamd(famdText, { unpack: false }).payload?.ink?.id
    return typeof id === 'string' && layout.inkIdsIn(text).includes(id)
  } catch (error) { return ifDamaged(false)(error) }
}

/** Whether a text note claims the handwriting (11.3): it is mirrored, or has an ink line whose drawing the `.famd` carries. */
const claimsInk = (famdText, noteText) => {
  if (famdMirrorsMarkdown(famdText, noteText)) return true
  const wanted = layout.inkIdsIn(noteText)
  if (!wanted.length) return false
  const { parseFamd, stripFamdPayload } = require('./famd.cjs')
  try { if (layout.inkIdsIn(stripFamdPayload(famdText)).some((id) => wanted.includes(id))) return true } catch { return false }
  try { return wanted.includes(parseFamd(famdText, { unpack: false }).payload?.ink?.id) } catch { return false }
}
/** Whether somebody typed text into the `.famd`. A damaged one has none: in doubt it does not go into a typed note. */
const hasTypedText = (famdText) => { try { return typedText(require('./famd.cjs').stripFamdPayload(famdText).replace(/\0/gu, '')) !== '' } catch { return false } }

/** What a conversion or an import calls the archive of a second note of the name: `X (PDF).fanote`, `X (PDF 2).fanote`, `X (2).fanote`. */
const LABELS = { pdf: /^ \((?:pdf(?: \d+)?|\d+)\)$/u, markdown: /^ \((?:markdown(?: \d+)?|\d+)\)$/u }
/** The archives of `kind` with a name a note called `X` can have got. `archives`: the ones a scan listed, else the folder is read. */
const archivesNamed = async (loc, dir, stem, kind, archives = null) => {
  const listed = new Set(archives ?? [])
  if (!archives) for (const directory of loc.candidates(dir.replace(/\/$/u, ''))) {
    for (const entry of await fsp.readdir(directory, { withFileTypes: true }).catch(unlessMissing([]))) if (entry.isFile() && layout.isFanotePath(entry.name)) listed.add(`${dir}${entry.name}`)
  }
  const start = fold(`${dir}${stem}`)
  const found = []
  for (const name of [...listed].sort()) {
    const folded = fold(name)
    if (!folded.startsWith(start)) continue
    const label = folded.slice(start.length, -layout.FANOTE_EXTENSION.length)
    if (label !== '' && !LABELS[kind].test(label)) continue
    if ((await peekSure(await loc.physical(name))).kind === kind) found.push(name)
  }
  return found
}
/** The archive of a typed note of the name that claims the handwriting, or null. */
const textArchiveOf = async (loc, famdPath, famdText, archives) => {
  const { dir, stem } = splitStem(famdPath)
  for (const name of await archivesNamed(loc, dir, stem, 'markdown', archives)) {
    try {
      if (claimsInk(famdText, Buffer.from(await (await store.readFanoteFile(await loc.physical(name))).archive.read(layout.ENTRY.noteMd)).toString('utf8'))) return name
    } catch (error) { ifDamaged(null)(error) }
  }
  return null
}

/** Whether handwriting says that it was written on a PDF. */
const famdOnPdf = (text) => { try { return /"pdf(?:Frame|Layout)"/u.test(text) && saysPdf(famdFactsOf(text)) } catch { return false } }

/** `companionOwnerOf`: nobody can say whose it is. Nothing of this name is converted then. */
const UNCLEAR = -2

/** The text of the typed note X.fanote; null without one, false when nobody can tell what the archive holds. */
const typedArchiveText = async (loc, famdPath, archives) => {
  const { dir, stem } = splitStem(famdPath)
  const name = layout.archivePathForStem(dir, stem)
  const file = await loc.physical(name)
  if (!await exists(file)) {
    if (archives?.has(name)) throw errorOf('ENOENT', `${name} is not there now`)
    return null
  }
  const { error, kind } = await peekSure(file)
  if (error) return false
  if (kind !== 'markdown') return null
  try { return Buffer.from(await (await store.readFanoteFile(file)).archive.read(layout.ENTRY.noteMd)).toString('utf8') } catch (failed) { return ifDamaged(false)(failed) }
}

/**
 * Which of the loose notes of one name (`mains`: their paths, `.md` first) the `.famd` belongs to, by "Whose X.famd is" of
 * FANOTE_FORMAT.md 11.3 (famdOwner.mjs): its index; -1 without any, or when it is that of a typed note that is an archive
 * already; `UNCLEAR`. Throws when one of the files cannot be read or is not there any more: a guess would put ink into the
 * wrong note. `archives`: the archives a scan listed.
 */
const companionOwnerOf = async (loc, mains, famdPath, archives = null) => {
  const isPdf = (main) => /\.pdf$/iu.test(main)
  if (!mains.length) return -1
  const famdText = await fsp.readFile(await loc.physical(famdPath), 'utf8')
  // A text alone has it, unless it says that it was made on a PDF (11.3 steps 5 to 9).
  const alone = mains.length === 1 && !isPdf(mains[0])
  if (alone && !famdText.includes('"pdfLayout"')) return 0
  const famd = famdFactsOf(famdText)
  if (alone && famdClosed(famd)) return 0
  const notes = []
  for (const main of mains) if (!isPdf(main)) notes.push({ file: main, text: await fsp.readFile(await loc.physical(main), 'utf8') })
  const pdf = mains.findIndex(isPdf)
  const archive = pdf >= 0 ? await typedArchiveText(loc, famdPath, archives) : null
  if (archive === false) return UNCLEAR
  if (archive !== null) notes.push({ file: layout.archivePathForStem(splitStem(famdPath).dir, splitStem(famdPath).stem), text: archive })
  const answer = famdOwner({ notes, famd: { ...famd, file: famdPath }, pdf: pdf >= 0 ? mains[pdf] : null })
  // A typed note of this name whose archive got a longer one (`X (Markdown).fanote`) claims it as well.
  // Not when the file says as well that it was made on the PDF (step 3).
  if (pdf >= 0 && answer.step !== 3 && !famdClosed(famd) && await textArchiveOf(loc, famdPath, famdText, archives)) return saysPdf(famd) ? UNCLEAR : -1
  if (answer.owner === 'unclear') return UNCLEAR
  // Without its PDF here, `waitsForPdf` says that the first text does not get it.
  return answer.owner === 'pdf' ? Math.max(0, pdf) : mains.indexOf(answer.note)
}

/** What the rule needs of handwriting. */
const famdFactsOf = (text) => readFamdFacts(text, require('./famd.cjs'))

/**
 * Handwriting beside texts (`textPaths`) that is not theirs, and whose PDF is not loose here: it says that it was written on
 * a PDF (copied before it), or it has no text, no note claims it, and the PDF of this name is an archive already
 * (`converted`, asked last). It waits for the importer, which knows the archives (11.3, "Handwriting beside a converted PDF").
 */
const waitsForPdf = async (loc, famdPath, textPaths, { read = (file) => fsp.readFile(file, 'utf8'), converted = async () => false } = {}) => {
  const text = await fsp.readFile(await loc.physical(famdPath), 'utf8')
  const notes = []
  for (const relative of [textPaths].flat()) notes.push(await read(await loc.physical(relative)))
  if (notes.some((note) => famdMirrorsMarkdown(text, note))) return false
  if (notes.some((note) => claimsInk(text, note))) return false
  return famdOnPdf(text) || (!hasTypedText(text) && await converted())
}

/**
 * Whether a folder still lists the same notes of one name as `scan` did: `(dir, stem) -> boolean`. One listing can lack a
 * file (a share that answers half, a file that "is not there" for a moment), and without the PDF beside it handwriting
 * looks like that of the text. So nothing decides whose handwriting is on one listing alone. Each folder is listed once.
 */
const createSecondListing = (scan, loc) => {
  const folders = new Map()
  const namesIn = async (dir) => {
    const names = new Set()
    let there = false
    for (const directory of loc.candidates(dir.replace(/\/$/u, ''))) {
      const entries = await fsp.readdir(directory, { withFileTypes: true }).catch(unlessMissing(null))
      there ||= entries !== null
      for (const entry of entries ?? []) if (entry.isFile()) names.add(entry.name)
    }
    if (!there) throw errorOf('ENOENT', `${dir} is not there now`)
    return names
  }
  let scanned = null
  return async (dir, stem) => {
    if (!scanned) {
      scanned = new Map()
      for (const relative of [...scan.files.keys(), ...scan.archives]) {
        const { dir: folder, name } = layout.splitPath(relative)
        if (!scanned.has(folder)) scanned.set(folder, new Set())
        scanned.get(folder).add(name)
      }
    }
    if (!folders.has(dir)) folders.set(dir, await namesIn(dir))
    const wanted = fold(stem)
    const ofNote = (names) => [...names ?? []].filter((name) => {
      const folded = fold(name)
      return [...MAIN_EXTENSIONS, '.famd', layout.FANOTE_EXTENSION].some((extension) => folded === `${wanted}${extension}`)
        || (folded.startsWith(`${wanted} (`) && folded.endsWith(layout.FANOTE_EXTENSION))
    }).sort().join('\0')
    return ofNote(scanned.get(dir)) === ofNote(folders.get(dir))
  }
}

const markerIds = (text, payloadWorksheets) => {
  const worksheets = new Set([...layout.worksheetIdsIn(text), ...payloadWorksheets])
  return { worksheets: [...worksheets], ink: layout.inkIdsIn(text) }
}

const worksheetsOfFamd = (text) => {
  try {
    const { parseFamd } = require('./famd.cjs')
    const parsed = parseFamd(text)
    return Array.isArray(parsed?.payload?.worksheets) ? parsed.payload.worksheets : []
  } catch {
    return []
  }
}

const hashFileStreaming = (target) => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256')
  fs.createReadStream(target).on('data', (chunk) => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')))
})

const LINK_FALLBACK = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS', 'EACCES'])
/** A temporary name the conversion's stale-temp sweep (STALE_TEMP) and sync both ignore. */
const temporaryBeside = (target) => path.join(path.dirname(target), `.fanotes-${process.pid}.${crypto.randomBytes(10).toString('hex')}.tmp`)

/**
 * Moves a file to `destination` without ever replacing one there, and never leaves two copies or a half one:
 * - one drive: a hard link, then the source is unlinked; when the source cannot go (locked, read-only folder) the new
 *   link is removed again and the error thrown (code `source-locked`), so a later try starts from the same state;
 * - else (or `forceCopy`): a copy under a temporary name beside the destination, flushed and compared with the source,
 *   linked to the final name (EEXIST-safe), then the source is unlinked (the destination is removed again if it cannot).
 * Returns 'moved' or 'exists'. `copy` is for tests.
 */
const moveExclusive = async (source, destination, { forceCopy = false, copy = (from, to) => fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL) } = {}) => {
  // Within one folder there is none to make: if it is not there, a share went away, and it would be made on the disk below.
  if (path.dirname(source) !== path.dirname(destination)) await makeFolders(path.dirname(destination))
  if (await exists(destination)) return 'exists'
  const unlinkSourceOrUndo = async () => {
    try {
      await fsp.unlink(source)
    } catch (error) {
      await fsp.unlink(destination).catch(() => {})
      throw errorOf('source-locked', `${source}: ${error?.code || error?.message || error}`, { cause: error })
    }
    return 'moved'
  }
  if (!forceCopy) {
    let linked = false
    try {
      await fsp.link(source, destination)
      linked = true
    } catch (error) {
      if (error?.code === 'EEXIST') return 'exists'
      if (!LINK_FALLBACK.has(error?.code)) throw error
    }
    if (linked) return unlinkSourceOrUndo()
  }
  const info = await fsp.stat(source)
  const temporary = temporaryBeside(destination)
  try {
    await copy(source, temporary)
    // The copy has the rights of its source, and a read-only file cannot be opened for the flush.
    const rights = info.mode & 0o777
    if (!(rights & 0o200)) await fsp.chmod(temporary, rights | 0o200)
    const handle = await fsp.open(temporary, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    if (!(rights & 0o200)) await fsp.chmod(temporary, rights).catch(() => {})
    if (await hashFileStreaming(temporary) !== await hashFileStreaming(source)) throw errorOf('verify-failed', `${destination} was not copied correctly`)
    await fsp.utimes(temporary, info.atime, info.mtime).catch(() => {})
    try {
      await fsp.link(temporary, destination)
    } catch (error) {
      if (error?.code === 'EEXIST') return 'exists'
      if (!LINK_FALLBACK.has(error?.code)) throw error
      // No hard links on that drive (FAT, some network shares): the name was free a moment ago.
      if (await exists(destination)) return 'exists'
      await fsp.rename(temporary, destination)
    }
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {})
  }
  return unlinkSourceOrUndo()
}

/** Removes `directory` and the folders below it when they hold no file. */
const pruneEmptyDirs = async (directory) => {
  let entries
  try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch { return }
  for (const entry of entries) if (entry.isDirectory()) await pruneEmptyDirs(path.join(directory, entry.name))
  await fsp.rmdir(directory).catch(() => {})
}

/** True when a file can be created in `directory` (a probe file, created and removed; Windows ignores folder modes). Throws when the drive does not say. */
const writableDir = async (directory) => {
  const probe = temporaryBeside(path.join(directory, 'x'))
  try {
    const handle = await fsp.open(probe, 'wx', 0o600)
    await handle.close()
    await fsp.rm(probe, { force: true })
    return true
  } catch (error) {
    if (!isDriveError(error) || ['EROFS', 'EACCES', 'EPERM'].includes(error.code)) return false
    throw error
  }
}

// ── One run per vault ────────────────────────────────────────────────────────────────────────────────────────────

const inUse = new Set()
/** The vaults a conversion, an undo, a repair or an import works on now: at most one of them at a time per vault. */
const vaultsInUse = {
  has: (root) => inUse.has(path.resolve(root)),
  add: (root) => { inUse.add(path.resolve(root)) },
  delete: (root) => { inUse.delete(path.resolve(root)) },
}

// ── What belongs to a note ──────────────────────────────────────────────────────────────────────────────────────────

const MAIN_EXTENSIONS = ['.md', '.markdown', '.pdf']

/** Where the blank side pages of a PDF note may be. */
const sidePagesOf = (main) => {
  const { dir, name } = layout.splitPath(main)
  return [...new Set([`${layout.PDF_SIDE_PREFIX}${main}.famd`, `${layout.PDF_SIDE_PREFIX}${dir}${name.slice(0, name.lastIndexOf('.'))}.pdf.famd`])]
}

/**
 * A file that belongs to a note and is not among the ones it was read with (`known`, a Set of paths): handwriting, side
 * pages, pictures or scenes made since (or brought by the sync), also the PDF or text whose `.famd` was taken for a page
 * of its own. The note must not be written, and its files must not go, without it. Null when nothing is missing.
 * Changed and deleted files are the caller's business.
 *   entries   entry -> path, of the files the note was read with
 *   has       (path) -> whether the file is there; `mayTake` whether the `.famd` is free
 *   readAs    (path) -> whether a file was read under this name or one that differs only in case or Unicode form. On a
 *             drive that ignores case, `has` finds that file (`x.famd` for `X.famd`): it is no new one. On other drives
 *             both can be there, so the names in the folder decide
 *   converted () -> whether the PDF of this name is an archive already (`waitsForPdf`)
 */
const arrivedFile = async ({ root, loc, kind, mainPath, entries, known, has: found, readAs, mayTake = () => true, converted }) => {
  if (kind === 'story') return (await storyFiles(await loc.physical(mainPath), mainPath)).find((file) => !known.has(file.path))?.path ?? null
  const { dir, stem } = splitStem(mainPath)
  const has = async (relative) => {
    if (!await found(relative)) return false
    if (known.has(relative) || !readAs(relative)) return true
    const names = await fsp.readdir(path.dirname(await loc.physical(relative, mainPath))).catch(() => null)
    return !names || names.includes(path.posix.basename(relative))
  }
  const mains = []
  for (const extension of MAIN_EXTENSIONS) {
    // `X.PDF` is this note itself, also on a drive where `X.pdf` finds it.
    if (mainPath.slice(dir.length + stem.length).toLowerCase() === extension) mains.push(mainPath)
    else if (await has(`${dir}${stem}${extension}`)) mains.push(`${dir}${stem}${extension}`)
  }
  if (kind === 'famd') return mains.find((main) => !known.has(main)) ?? null
  const famd = `${dir}${stem}.famd`
  if (!known.has(famd) && mayTake(famd) && await has(famd)) {
    const owner = await companionOwnerOf(loc, mains, famd)
    // Whose it is, nobody can say: the note stays as well.
    if (owner === UNCLEAR) return famd
    // Also asked when the text is in its archive already. Then the importer settles it there (11.6).
    if (mains[owner] === mainPath && !(kind === 'markdown' && await waitsForPdf(loc, famd, mains.filter((main) => !/\.pdf$/iu.test(main)), { read: textOf, converted }))) return famd
  }
  if (kind === 'pdf' && !entries[layout.ENTRY.sidePages]) for (const side of sidePagesOf(mainPath)) if (!known.has(side) && await has(side)) return side
  let text = ''
  const listed = []
  for (const entry of [layout.ENTRY.noteMd, layout.ENTRY.noteFamd]) {
    if (!entries[entry]) continue
    const body = await textOf(await loc.physical(entries[entry], mainPath))
    text += `\n${body}`
    if (entry === layout.ENTRY.noteFamd) listed.push(...worksheetsOfFamd(body))
  }
  const ids = markerIds(text, listed)
  return await newFileOfIds(root, 'worksheets', ids.worksheets, known) ?? await newFileOfIds(root, 'assets', ids.ink, known)
}

// ── Importer: families ───────────────────────────────────────────────────────────────────────────────────────────

/** One line per imported note: what went into which archive. Written before the originals go. */
const IMPORT_LOG = '.import-log.jsonl'
/** Originals on their way out (inside the backup folder): hashed a last time there, then deleted or put back. */
const LEAVING = '.leaving'
const WORKSHEETS_PREFIX = layout.WORKSHEETS_PREFIX
const QUIET_MS = 15_000
/** Between two looks at a file nobody vouches for. Above the coarsest clock and attribute cache of a network share. */
const SETTLE_MS = 3_000
/** Passes that wait for a record of an earlier run that cannot be read (`worthWaiting`). */
const RECORD_TRIES = 4
const PREVIEW_MS = 30_000
const SPACE_RESERVE = 1.2
const MAX_NAME_BYTES = 255

/** `listCopies` from the renderer: old list files that cannot be united with their archive, path -> SHA-256. */
const listCopiesOf = (options) => Object.fromEntries(Object.entries(options?.listCopies ?? {}).filter(([relative, sha]) => layout.isListFile(relative) && typeof sha === 'string'))

/** `<stem><suffix>.fanote`, the stem shortened when the name would be too long for a file system. */
const archiveName = (dir, stem, suffix = '') => {
  let short = stem
  while (Buffer.byteLength(`${short}${suffix}${layout.FANOTE_EXTENSION}`) > MAX_NAME_BYTES && short.length > 1) short = short.slice(0, -1)
  return `${dir}${short}${suffix}${layout.FANOTE_EXTENSION}`
}

/** Beside `<base>.fanote`: an old version of it. The same on every device, and the conflicts page knows the form. */
const conflictName = (dir, base, digest, created, copy) => {
  const at = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/u.exec(String(created))
  return archiveName(dir, base, ` (Konflikt alte Datei ${digest} ${at ? `${at[1]} ${at[2]}-${at[3]}` : '2000-01-01 00-00'}${copy === 1 ? '' : ` ${copy}`})`)
}

/** Why a note stays when one of its files could not be read. Anything that has nothing to do with files is thrown on. */
const problemOf = (error) => {
  if (MISSING.has(error?.code) || error?.code === 'changed') return 'changed'
  if (['EBUSY', 'ETXTBSY'].includes(error?.code)) return 'busy'
  if (isDriveError(error)) return 'unreadable'
  throw error
}

/**
 * The notes of a scan. Names that differ only in case or Unicode form count as one stem: Windows and macOS keep one
 * file for both. Of one stem, the plain name `X.fanote` goes to .md, then .markdown, else a .famd alone, else the PDF,
 * else the writing project; every other note of it gets a labelled name. Order: that list, then the file name.
 * `problem`: a file of this name could not be read, so it is not known what belongs together. All of them stay as they
 * are in this pass; other notes are not held up. `converted(dir, stem)`: whether the PDF of this name is an archive already.
 */
const familiesOf = async (scan, loc, converted) => {
  const groups = new Map()
  const groupOf = (dir, stem) => {
    const key = fold(`${dir}${stem}`)
    if (!groups.has(key)) groups.set(key, { markdown: [], pdf: [], famd: [], story: [] })
    return groups.get(key)
  }
  for (const [relative, info] of scan.files) {
    const { dir, stem, extension } = splitStem(relative)
    const lower = extension.toLowerCase()
    const list = lower === '.famd' ? 'famd' : lower === '.pdf' ? 'pdf' : 'markdown'
    groupOf(dir, stem)[list].push({ path: relative, dir, stem, extension, ...info })
  }
  for (const [relative, files] of scan.stories) {
    const { dir, name } = layout.splitPath(relative)
    const stem = name.slice(0, name.lastIndexOf('.'))
    groupOf(dir, stem).story.push({ path: relative, dir, stem, files })
  }
  const rank = (file) => (file.extension === '.md' ? 0 : file.extension.toLowerCase() === '.md' ? 1 : file.extension === '.markdown' ? 2 : 3)
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const families = []
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key)
    group.markdown.sort((a, b) => rank(a) - rank(b) || byPath(a, b))
    for (const list of [group.pdf, group.famd, group.story]) list.sort(byPath)
    const mains = [
      ...group.markdown.map((main) => ({ kind: 'markdown', main, famd: null })),
      ...group.pdf.map((main) => ({ kind: 'pdf', main, famd: null })),
    ]
    const alone = []
    let unclear = false
    // The sync is still bringing a file of this name.
    const arriving = scan.arriving?.has(key)
    let problem = arriving ? 'changed' : [...group.markdown, ...group.pdf, ...group.famd, ...group.story].some((file) => scan.unreadable.has(file.path)) ? 'unreadable' : null
    if (!problem) try {
      for (const famd of group.famd) {
        // A companion belongs to a note with exactly its stem.
        // Where a text and a PDF have the name, forms that differ in case or Unicode are one name (11.3); a note with a `.famd`
        // of exactly its own stem has that one.
        const one = group.markdown.length > 0 && group.pdf.length > 0
        const same = mains.filter((item) => !item.famd && (item.main.stem === famd.stem || (one && !group.famd.some((other) => other.stem === item.main.stem))))
        const index = await companionOwnerOf(loc, same.map((item) => item.main.path), famd.path, scan.archives)
        if (index === UNCLEAR) { unclear = true; continue }
        const owner = same[index]
        const texts = same.filter((item) => item.kind === 'markdown').map((item) => item.main.path)
        if (owner?.kind === 'markdown' && await waitsForPdf(loc, famd.path, texts, { converted: () => converted(famd.dir, famd.stem) })) alone.push({ kind: 'famd', main: famd, famd: null, waits: true })
        else if (owner) owner.famd = famd
        else alone.push({ kind: 'famd', main: famd, famd: null })
      }
    } catch (error) { problem = problemOf(error) }
    if (problem || unclear) {
      for (const item of mains) item.famd = null
      alone.splice(0, alone.length, ...group.famd.map((main) => ({ kind: 'famd', main, famd: null })))
    }
    const ordered = [
      ...mains.filter((item) => item.kind === 'markdown'), ...alone, ...mains.filter((item) => item.kind === 'pdf'),
      ...group.story.map((main) => ({ kind: 'story', main, famd: null })),
    ]
    const identity = (item) => `${item.kind}${item.kind === 'markdown' ? item.main.extension.toLowerCase() : ''}`
    ordered.forEach((item, index) => families.push({
      // `waits`: handwriting on a PDF that is not loose here, beside a text: neither the text's nor a page of its own.
      // `unclear`: a note and a PDF of one name, and nobody can say whose the handwriting is. All of them stay as they are.
      ...item, ...(problem ? { problem } : unclear ? { unclear } : {}), dir: item.main.dir, stem: item.main.stem,
      plain: index === 0 && !layout.isListNameOfOther(item.main.dir, item.main.stem, item.kind, item.main.extension),
      // `X.pdf` beside `X.PDF`: an X.fanote of this kind is the other one's, not an older version of this note.
      twin: ordered.slice(0, index).some((other) => identity(other) === identity(item)),
    }))
  }
  return families
}

/** A scan that knows which files the sync is still bringing (`paths`): what has their name waits. */
const withArriving = (scan, paths) => {
  scan.arriving = new Set((paths ?? []).map((relative) => { const { dir, stem } = splitStem(relative); return fold(`${dir}${stem}`) }))
  return scan
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })
const decode = (bytes) => { try { return strictUtf8.decode(bytes) } catch { return null } }
const sameText = (a, b) => a.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n') === b.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n')
const stable = (value) => (Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value)

/** Why a .famd must not be imported ('damaged'), or null: its header names a payload that cannot be read. */
const famdProblem = (bytes) => {
  if (!bytes.length || bytes.includes(0)) return 'damaged'
  const text = decode(bytes)
  if (text === null) return 'damaged'
  try {
    const { famdLooksStored, parseFamd } = require('./famd.cjs')
    return famdLooksStored(text) && !parseFamd(text).payload ? 'damaged' : null
  } catch { return 'damaged' }
}

const famdBodyIsEmpty = (bytes) => {
  try { return !String(require('./famd.cjs').parseFamd(decode(bytes)).markdown || '').trim() } catch { return false }
}

/**
 * What one import did besides converting, from its log in the backup folder `directory`: the versions that stand
 * beside their note as "Konflikt" and are still there, and how many old copies were only removed. Null: not an import.
 */
const importDetails = async (directory, physical) => {
  const text = await fsp.readFile(path.join(directory, IMPORT_LOG), 'utf8').catch(() => null)
  if (text === null) return null
  const items = new Map()
  for (const line of text.split('\n')) {
    try { const item = JSON.parse(line); if (typeof item?.target === 'string') items.set(item.mainPath, item) } catch { /* cut short */ }
  }
  const conflicts = []
  for (const item of items.values()) if (item.conflict && await Promise.resolve().then(() => physical(item.target)).then(exists).catch(() => false)) conflicts.push(item.target)
  return { conflicts, duplicates: [...items.values()].filter((item) => item.adopted).length }
}

/** A whole PDF ends with its end mark. A copy under way has no end yet, or zeros where a copier reserved the space. */
const pdfProblem = (bytes) => pdfProblemOf({ size: bytes.length, head: bytes.subarray(0, 1024), tail: bytes.subarray(-2048) })
/** The same from the size, the first 1024 and the last 2048 bytes, for a file nobody wants to read whole. */
const pdfProblemOf = ({ size, head, tail }) => {
  if (!size) return 'damaged'
  if (!head.includes('%PDF-')) return head.some((value) => value !== 0) ? 'damaged' : 'incomplete'
  // A web-optimised PDF has an end mark near its start as well, but says how long it is.
  const length = head.includes('/Linearized') ? /\/L\s+(\d+)/u.exec(head.toString('latin1')) : null
  if (length && Number(length[1]) > size) return 'incomplete'
  return tail.includes('%%EOF') ? null : 'incomplete'
}

/** The same entry for the sync too: equal bytes, other line endings, or a .famd that differs only in its statistics. */
const sameEntry = (entry, left, right) => {
  if (left.length === right.length && Buffer.compare(Buffer.from(left), Buffer.from(right)) === 0) return true
  if (!/\.(?:md|famd)$/u.test(entry)) return false
  const a = decode(left)
  const b = decode(right)
  if (a === null || b === null) return false
  if (sameText(a, b)) return true
  if (!entry.endsWith('.famd')) return false
  try {
    const { parseFamd } = require('./famd.cjs')
    const content = (text) => {
      const { markdown, payload } = parseFamd(text)
      if (!payload) throw new Error('no payload')
      return [markdown, JSON.stringify(stable({ ...payload, updatedAt: null, pageStats: null }))]
    }
    const [leftBody, leftPayload] = content(a)
    const [rightBody, rightPayload] = content(b)
    return leftPayload === rightPayload && sameText(leftBody, rightBody)
  } catch { return false }
}

const syncDirectory = async (directory) => {
  try {
    const handle = await fsp.open(directory, fs.constants.O_RDONLY)
    try { await handle.sync() } finally { await handle.close() }
  } catch { /* some file systems cannot flush a folder */ }
}

/** Files of a story folder that an archive could not take along (links, devices, an unreadable folder): keep it loose. */
const storyIsComplete = async (directory) => {
  let entries
  try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch { return false } // it stays then, whatever the reason
  for (const entry of entries) {
    if (/\.tmp$/iu.test(entry.name) || entry.name.startsWith('~$')) continue
    if (entry.isDirectory() ? !await storyIsComplete(path.join(directory, entry.name)) : !entry.isFile()) return false
  }
  return true
}

// ── Importer ─────────────────────────────────────────────────────────────────────────────────────────────────────

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES', 'EROFS', 'ETXTBSY'])
const NO_SPACE = new Set(['ENOSPC', 'EDQUOT'])

/**
 * Needs nothing but Node and works on a local drive or a network share (no hard links, coarse times, names that ignore
 * case, an exclusive create that may not be one). It never watches anything: the caller decides when to run it.
 * Everything in `config` is optional:
 *   appVersion, deviceName        written into the archives / shown with the backup; never part of a name
 *   accountReady(root)            -> boolean, asked at the start of every run: may this vault hold archives now? False:
 *                                 nothing is read or written. A caller without it answers with `synced` (see `run`)
 *   isBusy(path, archive)         -> boolean: the note is open or being saved. `archive`: the .fanote it is in, when it
 *                                 is one already (`path` is then the name the app shows it under, no file)
 *   withNoteLock(paths, op)       runs `op` while nobody else of this program writes these paths
 *   isCurrentVault(root)          -> boolean, before every note: false stops the run (the app opened another vault)
 *   onWriting(root, paths)        before an archive appears in the vault: its name and the path the app shows it under
 *   replaceArchive(root, archive, write)   runs `write`, which puts handwriting into an archive that is there: an open
 *                                 working copy of it is saved before and read again after
 *   onRenamed(root, moves)        a note got another name (`X.pdf` beside `X.md`: `X (PDF).pdf`): what is kept by path
 *                                 follows. `moves`: [{ from, to }], the note first, then its .famd, only if it is this
 *                                 note's own: beside `X.md` the `X.famd` belongs to the text note and stays
 *   beforeRun(root)               first step of a run that may work on this vault, with the vault held
 *   onImported(root, result)      after a run that imported something or left something
 *   backupFolder(root)            -> absolute folder of the originals (default `.fanotes/legacy-backup` in the vault)
 *   folderLocations(root)         -> { logicalFolder: [absolute] }; throws when the links cannot be read: no import
 *   vaultHasSyncHistory(root)     -> whether this vault ever synced on this device: then only an account that is ready imports
 *   renderPreview(family)         -> PDF bytes or null (a placeholder the app replaces when the note is opened)
 *   writeFanote(input)            the archive writer (default: the format core on this thread)
 *   freeBytes(root), log(message, data), now()
 *   quietMs (15 s)                a file modified more recently than that waits
 *   isStatisticsSave(path, mtimeMs)  ... unless the app itself gave it that time and only moved page statistics on
 *   settleMs (3 s)                time between the two looks at a file: size and modification time must stay the same.
 *                                 The first run over new files waits that long; later runs compare with the last look
 *   previewBudgetMs (30 s)
 */
const createImporter = (config = {}) => {
  const cfg = {
    appVersion: config.appVersion || '0.0.0',
    deviceName: config.deviceName || 'Gerät',
    now: config.now || (() => Date.now()),
    renderPreview: config.renderPreview || null,
    writeFanote: config.writeFanote || core.writeFanote,
    withNoteLock: config.withNoteLock || (async (_paths, operation) => operation()),
    isBusy: config.isBusy || (async () => false),
    isStatisticsSave: config.isStatisticsSave || (() => false),
    freeBytes: config.freeBytes || (async (root) => {
      const info = await fsp.statfs(root)
      // Some network shares report no size at all: not knowing is not full.
      return Number(info.blocks) > 0 ? Number(info.bavail) * Number(info.bsize) : Infinity
    }),
    folderLocations: config.folderLocations || (() => ({})),
    vaultHasSyncHistory: config.vaultHasSyncHistory || (async () => false),
    accountReady: config.accountReady || null,
    isCurrentVault: config.isCurrentVault || (() => true),
    onWriting: config.onWriting || (() => {}),
    replaceArchive: config.replaceArchive || (async (_root, _archive, write) => write()),
    onRenamed: config.onRenamed || (async () => {}),
    beforeRun: config.beforeRun || (async () => {}),
    onImported: config.onImported || (() => {}),
    backupFolder: config.backupFolder || ((root) => abs(root, BACKUP_ROOT)),
    settleMs: config.settleMs ?? SETTLE_MS,
    log: config.log || (() => {}),
    arriving: config.arriving || (() => []),
    quietMs: config.quietMs ?? QUIET_MS,
    previewBudgetMs: config.previewBudgetMs ?? PREVIEW_MS,
  }
  /** Whether somebody may still be at work on this file. A note that is only looked at gets a new time for its statistics. */
  const isFresh = (relative, mtimeMs, ahead = 0) => Math.abs(cfg.now() - mtimeMs) + ahead < cfg.quietMs && !cfg.isStatisticsSave(relative, Math.floor(mtimeMs))
  const backupDir = (root, id) => path.join(cfg.backupFolder(root), id)
  const ownBackups = (root) => path.resolve(cfg.backupFolder(root)) === path.resolve(abs(root, BACKUP_ROOT))
  /** Always inside the vault: leaving is a rename, which a backup folder on another drive would not allow. */
  const leavingDir = (root, id) => abs(root, `${BACKUP_ROOT}/${id}/${LEAVING}`)
  const locatorOf = async (root) => createLocator(root, await cfg.folderLocations(root))

  // The log of an import -----------------------------------------------------------------------------------------------

  /**
   * A record of an earlier run that cannot be read. True: worth waiting for, whoever needs it stays as it is. After a few
   * passes it counts as not there: on a share it can belong to a program whose files this one may not read, and no note
   * waits for that for ever.
   */
  const unreadRecords = new Map()
  let passes = 0
  const worthWaiting = (record, error) => {
    if (MISSING.has(error?.code)) return false
    if (!isDriveError(error)) throw error
    const last = unreadRecords.get(record) ?? { count: 0, pass: -1 }
    if (last.pass !== passes) unreadRecords.set(record, { count: last.count + 1, pass: passes })
    return unreadRecords.get(record).count < RECORD_TRIES
  }

  const readLog = async (root, id) => {
    const text = await textOf(path.join(backupDir(root, id), IMPORT_LOG))
    const items = new Map()
    for (const line of text.split('\n')) {
      let item
      try { item = JSON.parse(line) } catch { continue } // an empty or torn last line
      if (item.cancelled) items.delete(item.cancelled)
      else if (item.mainPath && item.legacy) items.set(item.mainPath, item)
    }
    return [...items.values()]
  }
  const appendLog = async (root, id, item) => {
    const handle = await fsp.open(path.join(backupDir(root, id), IMPORT_LOG), 'a', 0o600)
    try {
      // The newline first: a line a kill tore apart never swallows the next one.
      await handle.writeFile(`\n${JSON.stringify(item)}\n`)
      await handle.sync()
    } finally { await handle.close() }
  }
  /** The folders of the imports, newest first. `unknown`: the error of one that cannot be read, what it knows is missing here. */
  const importFolders = async (root) => {
    const folders = []
    let unknown = null
    const missingNow = (record) => (error) => { if (worthWaiting(record, error)) unknown = error }
    const read = async (record, operation) => { const value = await operation(); unreadRecords.delete(record); return value }
    const all = cfg.backupFolder(root)
    const names = await read(all, () => fsp.readdir(all).catch(unlessMissing([]))).catch(missingNow(all)) ?? []
    for (const id of names) {
      if (!/^[a-z0-9-]{8,64}$/u.test(id)) continue
      const file = path.join(backupDir(root, id), BACKUP_INFO)
      const info = await read(file, () => fsp.readFile(file, 'utf8').then(JSON.parse).catch(unlessDrive(null))).catch(missingNow(file))
      if (info?.kind === 'import') folders.push({ id, info })
    }
    folders.sort((a, b) => (String(a.info.createdAt) < String(b.info.createdAt) ? 1 : -1))
    return { folders, unknown }
  }

  // The conversion's journal ------------------------------------------------------------------------------------------

  const loadOldJournal = async (root) => {
    const data = await readJson(abs(root, JOURNAL_PATH))
    return data && data.v === 1 && Array.isArray(data.items) && data.migrations?.[data.id] ? data : null
  }
  /** A conversion or an undo that did not finish: it has to finish first, the importer waits. */
  const oldRunOpen = (journal) => Boolean(journal) && (
    (!journal.migrations[journal.id].finishedAt && !journal.migrations[journal.id].revertedAt)
    || Object.values(journal.migrations).some((run) => run.revertStartedAt && !run.revertedAt))
  /** A note the user converted back and did not change since stays as it is until the user turns the format on again. */
  const convertedBack = (journal, mainPath, hashes) => Boolean(journal) && journal.items.some((item) => item.state === 'reverted'
    && [item, item.revertedAs].some((note) => note?.mainPath === mainPath && Object.entries(hashes).every(([relative, hash]) => note.legacy[relative] === hash)))
  /**
   * Until the conversion's "undo" goes: a finished import is one of its finished runs, so Settings lists it, "convert
   * back" restores it, and new notes of this vault are archives also before the renderer said so.
   */
  const addToOldJournal = async (root, id, info, logged) => {
    // Not the handwriting or side pages that went into the archive of their note: "convert back" of the note writes them
    // out with it, as they are then. As an entry of their own they would take the whole note back, or restore an old state.
    const items = logged.filter((item) => !item.companion)
    if (!items.length) return
    const data = await loadOldJournal(root) ?? { v: 1, id, device: cfg.deviceName, migrations: {}, items: [] }
    const finishedAt = new Date(cfg.now()).toISOString()
    data.id = id
    data.device = cfg.deviceName
    data.startedAt = info.createdAt
    data.migrations[id] = { startedAt: info.createdAt, finishedAt, mode: 'import', device: cfg.deviceName, appVersion: cfg.appVersion, notes: items.length }
    data.items = [...data.items.filter((item) => item.migrationId !== id), ...items.map((item) => ({ ...item, migrationId: id, desired: item.target, naming: 'import', located: true, state: 'removed' }))]
    await writeJsonAtomic(abs(root, JOURNAL_PATH), data)
  }

  // Files an import left behind --------------------------------------------------------------------------------------

  /**
   * Which loose PDF or Markdown went into which archive, from every import and conversion this device still knows. Throws
   * when a part of that cannot be read: handwriting that needs a record to find its note waits then.
   */
  const historyOf = async (root) => {
    const { folders, unknown } = await importFolders(root)
    if (unknown) throw unknown
    const found = []
    found.runs = new Map(folders.map(({ id }) => [id, []]))
    const add = (item, startedAt, finishedAt) => {
      if (['pdf', 'markdown'].includes(item?.kind) && typeof item.mainPath === 'string' && typeof item.target === 'string' && item.legacy) found.push({ item, startedAt: Date.parse(startedAt), finishedAt: finishedAt ? Date.parse(finishedAt) : Infinity })
    }
    for (const { id, info } of folders) {
      const items = await readLog(root, id).catch((error) => { if (worthWaiting(`${id} log`, error)) throw error; return [] })
      found.runs.set(id, items)
      for (const item of items) add(item, info.createdAt, info.finishedAt)
    }
    const journal = await loadOldJournal(root)
    for (const item of journal?.items ?? []) {
      const migration = journal.migrations[item.migrationId]
      if (item.state === 'removed' && migration && migration.mode !== 'import') add(item, migration.startedAt, migration.finishedAt)
    }
    return found
  }

  /** Every physical PDF side page, including pages this device has no ownership record for yet. */
  const physicalSidePagePaths = async (root) => {
    const found = []
    const walk = async (relDir) => {
      for (const entry of await fsp.readdir(abs(root, relDir), { withFileTypes: true }).catch(() => [])) { // seen by a later pass
        const relative = `${relDir}/${entry.name}`
        if (entry.isFile() && STALE_TEMP.test(entry.name)) await sweepStaleTemp(abs(root, relative))
        if (skippedName(entry.name)) continue
        if (entry.isDirectory()) await walk(relative)
        else if (entry.isFile() && /\.pdf\.famd$/iu.test(entry.name)) found.push(relative)
      }
    }
    await walk(layout.PDF_SIDE_PREFIX.slice(0, -1))
    return found.sort()
  }

  /**
   * Side pages whose PDF is in an archive by now: written while it was imported, or by a device that did not know yet.
   * Only those this device has a record of; `main` is the file itself, `side` says that its stem is not the note's.
   */
  const leftSidePages = async (root, scan, prefixes, found = null) => {
    found ??= await physicalSidePagePaths(root)
    if (!found.length) return []
    const taken = new Set([...scan.files.keys()].filter((relative) => /\.pdf$/iu.test(relative)).flatMap(sidePagesOf))
    // In a folder that cannot be listed the PDF may be loose all the same.
    const listed = (relative) => ![...scan.unreadable.keys()].some((folder) => relative.startsWith(`${layout.PDF_SIDE_PREFIX}${folder}/`))
    const free = found.filter((relative) => !taken.has(relative) && listed(relative) && !underPrefix(relative, prefixes))
    if (!free.length) return []
    const known = new Set((await historyOf(root)).filter(({ item }) => item.kind === 'pdf').flatMap(({ item }) => sidePagesOf(item.mainPath)))
    const families = []
    for (const relative of free.filter((file) => known.has(file)).sort()) {
      const info = await fsp.lstat(abs(root, relative)).catch(() => null)
      if (info?.isFile()) families.push({ kind: 'famd', side: true, main: { path: relative, ...splitStem(relative), ...statOf(info) }, famd: null, dir: splitStem(relative).dir, stem: splitStem(relative).stem, plain: false, twin: false })
    }
    return families
  }

  /**
   * The archive of a PDF that loose handwriting or side pages belong to (a typed note's: `noteOfCompanion`).
   * `{ join, entry }` only when it is certain: this device has a record that the PDF of exactly this name went into that
   * archive, the archive still holds the same PDF and has no such entry yet, and the handwriting says that it was
   * written on a PDF or was begun while the loose PDF was being imported.
   * `{ covered }`: the archive has it already. `{ problem: 'unclear' }`: it may belong to X.fanote. Null:
   * a page of its own.
   * An archive that has other handwriting takes the file only when that is the one this device put there and the file
   * contains all of it (`replaces`: its hash). Else it stays loose.
   */
  const joinFor = async (ctx, family, files) => {
    const [file] = files
    const entry = family.side ? layout.ENTRY.sidePages : layout.ENTRY.noteFamd
    ctx.history ??= await historyOf(ctx.root)
    const own = (item) => item.kind === 'pdf' && (family.side ? sidePagesOf(item.mainPath).includes(family.main.path)
      : splitStem(item.mainPath).dir === family.dir && splitStem(item.mainPath).stem === family.stem)
    const records = ctx.history.filter(({ item }) => own(item))
    const payload = (() => { try { return require('./famd.cjs').parseFamd(decode(file.bytes)).payload } catch { return null } })()
    const begun = Date.parse(payload?.ink?.createdAt)
    const belongs = (opened, { item, startedAt, finishedAt }) => {
      if (!holdsPdf(opened, { item })) return false
      return Boolean(family.side) || Boolean(payload?.pdfFrame) || (begun >= startedAt - 60_000 && begun <= finishedAt)
    }
    const plain = archiveName(family.dir, family.stem)
    const recorded = new Set(records.map(({ item }) => item.target))
    const names = new Set([...recorded, ...(family.side ? [] : [ctx.names.has(plain) ? plain : ctx.archives.get(fold(plain)), ...await archivesNamed(ctx.loc, family.dir, family.stem, 'pdf', ctx.names)])])
    /** Whether the entry is still what this device put into the archive last: with the note itself, or with a later file. */
    const isOurs = (name, there) => {
      const sha = sha256(there)
      return [...records.map(({ item }) => item), ...[...ctx.history.runs.values()].flat().filter((item) => item.companion)]
        .some((item) => item.target === name && item.entries?.[entry] && item.legacy[item.entries[entry]] === sha)
    }
    const holdsPdf = (opened, { item }) => { const document = opened.entries.get(layout.ENTRY.documentPdf); return Boolean(document) && sha256(document) === item.legacy[item.mainPath] }
    const looseText = decode(file.bytes) ?? ''
    let blocked = false
    let replaces = null
    const certain = []
    let held = null
    let unclear = false
    for (const name of names) {
      if (!name || !ctx.names.has(name)) continue
      const opened = await openArchive(await ctx.loc.physical(name))
      if (!opened && recorded.has(name)) blocked = true
      if (opened?.archive.kind !== 'pdf') continue
      const there = opened.entries.get(entry)
      if (there) {
        if (sameEntry(entry, file.bytes, there)) return { covered: name, opened, entry }
        // Typed text of its own: a page that only has the name.
        if (!family.side && hasTypedText(looseText) && !sameTyped(looseText, decode(there) ?? '')) continue
        unclear = true
        if (records.some((record) => record.item.target === name && holdsPdf(opened, record)) && isOurs(name, there) && containsHandwriting(looseText, decode(there) ?? '')) {
          certain.push(name)
          held = opened
          replaces = sha256(there)
        }
        continue
      }
      unclear = true
      if (records.some((record) => record.item.target === name && belongs(opened, record))) {
        certain.push(name)
        held = opened
      }
    }
    if (certain.length !== 1) return blocked ? { problem: 'unreadable' } : unclear ? { problem: 'unclear' } : null
    const [name] = certain
    if (underPrefix(name, ctx.prefixes)) return { problem: 'busy' }
    const archiveFile = await ctx.loc.physical(name)
    if (!await writableDir(path.dirname(archiveFile))) return { problem: 'read-only' }
    const info = await fsp.lstat(archiveFile)
    if (Math.abs(cfg.now() - info.mtimeMs) < cfg.quietMs || await cfg.isBusy(layout.logicalPathFor(name, 'pdf', held.archive.manifest.legacyExtension) ?? name, name)) return { problem: 'busy' }
    if (await cfg.freeBytes(ctx.root) < info.size + file.size + 1024 * 1024) throw errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.')
    const target = { join: name, opened: held, entry, replaces }
    target.belongs = (opened) => (replaces === null ? !opened.entries.has(entry) : opened.entries.has(entry) && sha256(opened.entries.get(entry)) === replaces)
      && records.some((record) => record.item.target === name && (replaces === null ? belongs : holdsPdf)(opened, record))
    return target
  }

  /** The archive with other entries: the same note (names, dates, unknown keys), changed at `modified`. */
  const rebuilt = async (archive, entries, modified) => {
    const { manifest } = archive
    const { bytes } = await cfg.writeFanote({
      kind: manifest.kind, title: manifest.title, created: manifest.created,
      modified: new Date(Math.max(Date.parse(manifest.modified) || 0, Number(modified) || Date.parse(modified) || 0)).toISOString(),
      generator: store.generatorFor(cfg.appVersion),
      entries,
      // Of the content before: the app renders a new one, as after any edit.
      preview: { source: manifest.preview?.source ?? store.PLACEHOLDER_PREVIEW_SOURCE },
      ...(manifest.legacyExtension ? { legacyExtension: manifest.legacyExtension } : {}),
      unknownKeys: archive.unknownKeys,
    })
    return bytes
  }
  const tooLarge = (ctx, bytes) => bytes.length > Math.min(ctx.maxArchiveBytes || Infinity, store.MAX_ARCHIVE_BYTES)

  /**
   * The only way something gets into an archive that is there. The archive is read again here, because an open note may
   * have been saved into it a moment ago: `change({ archive, entries, sha256 })` gets what it holds now and returns all
   * its new entries, or null when that is not what the caller decided on. Nothing is replaced that was not read.
   * Returns `{ problem }` or `{ joined }`, which `leaveJoined` needs to take it out again.
   */
  const writeInto = async (ctx, name, file, modified, change, keep = null) => {
    let outcome = { problem: 'changed' }
    await cfg.replaceArchive(ctx.root, name, async () => {
      const before = await store.readFanoteFile(file)
      const { archive } = before
      if (archive.readOnly || archive.warnings.length) return
      const next = change({ archive, entries: await archive.readAll(), sha256: before.sha256 })
      if (!next) return
      const bytes = await rebuilt(archive, next, modified)
      if (tooLarge(ctx, bytes)) { outcome = { problem: 'too-large' }; return }
      await keep?.(before)
      cfg.onWriting(ctx.root, [name, layout.logicalPathFor(name, archive.kind, archive.manifest.legacyExtension) ?? name])
      const unchanged = async () => { if (await hashFileStreaming(file) !== before.sha256) throw errorOf('changed', `${name} changed`) }
      const { sha256: sha } = await store.writeFanoteFile(file, bytes, { expectedEntries: next, beforeReplace: unchanged })
      outcome = { joined: { name, file, sha, before: before.bytes } }
    })
    return outcome
  }

  /** The archive as it was, in the backup folder of this run, before its handwriting is replaced. */
  const keepArchive = async (ctx, name, { bytes, sha256: sha }) => {
    const target = path.join(backupDir(ctx.root, ctx.id), 'edited-archives', ...`${name.slice(0, -layout.FANOTE_EXTENSION.length)}.${sha.slice(0, 12)}${layout.FANOTE_EXTENSION}`.split('/'))
    if (await exists(target)) { if (await hashFileStreaming(target) === sha) return; throw errorOf('backup-mismatch', `Backup of ${name} does not match`) }
    await makeFolders(path.dirname(target))
    const temporary = temporaryBeside(target)
    try {
      const handle = await fsp.open(temporary, 'wx', 0o600)
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      if (await hashFileStreaming(temporary) !== sha) throw errorOf('backup-mismatch', `Backup of ${name} does not match`)
      await fsp.rename(temporary, target)
    } finally { await fsp.rm(temporary, { force: true }).catch(() => {}) }
    await syncDirectory(path.dirname(target))
  }

  /**
   * The order every import keeps: backup, archive, read back, log, and only then the originals go. A run killed anywhere
   * in between is done again and comes to the same result; one that cannot finish leaves the originals where they are.
   *   taken      the files the archive holds afterwards, `originals` those of them that go
   *   place(state)   writes. Returns `{ problem }` or `{ file, holds }`: the archive and whether its entries are right.
   *                  What has to go again when the originals stay: `state.written` (a new archive), `state.joined`
   *   arrived()  whether something that belongs to the note came since it was read
   *   away()     whether the folder of the note is another one than it was read from (a share that went away)
   * Returns null when everything is done, else what `importLocked` returns for a note that stays.
   */
  const carryOut = async (ctx, item, { taken, originals, place, arrived, away }) => {
    const left = (reason) => ({ outcome: 'left', reason })
    const state = { written: null, joined: null }
    const made = []
    let logged = false
    let removed = false
    try {
      await openBackup(ctx)
      for (const file of taken) {
        if (file.role === 'asset') continue
        const backup = await backUp(ctx, item, file)
        file.backup = backup.target
        if (backup.made) made.push({ ...backup, file })
      }
      const { problem, file, holds } = await place(state)
      if (problem) return left(problem)
      // Read back from its final name before anything goes.
      const back = await openArchive(file)
      if (!back) throw errorOf('verify-failed', `${item.target} cannot be read back`)
      if (!holds(back.entries)) throw errorOf('verify-failed', `${item.target} does not hold what was put into it`)
      item.contentHash = back.archive.manifest.contentHash
      // Before the log and before an original goes. A part of another note (handwriting, side pages) has no name of its own.
      if (!item.companion) {
        const older = isConflictCopy(item) ? await olderTry(ctx, item) : null
        if (older || !isConflictCopy(item)) await withList(ctx, () => claimAlias(ctx.root, ctx.journal?.items ?? [], item, older))
      }
      ctx.logged = true
      await appendLog(ctx.root, ctx.id, item)
      logged = true
      if (await arrived?.()) return left('changed')
      const outcome = await removeOriginals(ctx, item, originals, { arrived, away })
      if (outcome !== 'removed') return left(outcome)
      removed = true
      return null
    } catch (error) {
      // Another writer took the name between the look and the write.
      if (error?.code === 'EEXIST' || error?.code === 'changed') return left('changed')
      if (NO_SPACE.has(error?.code)) throw errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.')
      if (error?.code === UNREADABLE) throw error
      cfg.log('fanote import: a note stays in the old format', { path: item.mainPath, error: String(error?.message || error) })
      return left(LOCKED.has(error?.code) ? 'locked' : 'failed')
    } finally {
      if (!removed && state.joined) await leaveJoined(ctx, state.joined)
      if (!removed && ctx.id) await leaveLoose(ctx, item, { made, written: state.written, logged, away })
    }
  }

  /** The loose file could not go: the archive is as before, unless somebody wrote into it since. */
  const leaveJoined = async (ctx, { name, file, sha, before }) => {
    const ours = async () => { if (await hashFileStreaming(file).catch(() => null) !== sha) throw errorOf('changed', `${name} changed`) }
    await cfg.replaceArchive(ctx.root, name, async () => {
      await ours()
      cfg.onWriting(ctx.root, [name])
      await store.writeFanoteFile(file, before, { beforeReplace: ours })
    }).catch((error) => cfg.log('fanote import: handwriting stays in its archive and beside it', { path: name, error: String(error?.message || error) }))
  }

  const isOfPdf = ({ dir, stem }) => ({ item }) => item.kind === 'pdf' && splitStem(item.mainPath).dir === dir && splitStem(item.mainPath).stem === stem
  /** `(dir, stem)` -> whether the PDF of this name went into an archive: by the records of this device, or by the name of one. */
  const pdfConverted = (root, loc, archives, known = null) => {
    let history = known
    return async (dir, stem) => {
      history ??= await historyOf(root)
      return history.some(isOfPdf({ dir, stem })) || (await archivesNamed(loc, dir, stem, 'pdf', archives)).length > 0
    }
  }

  // One note ----------------------------------------------------------------------------------------------------------

  /** Reads a family whole. Returns `{ problem }` for one that has to stay as it is, or its files with their hashes. */
  const readFamily = async (ctx, family) => {
    const { root, loc } = ctx
    const folderNow = async () => folderIdOf(path.dirname(await loc.physical(family.main.path)))
    const folder = await folderNow().catch(() => null)
    const away = async () => await folderNow() !== folder
    const files = [] // { path, entry, bytes, sha, role: 'note' | 'side' }
    const add = async (relative, entry, role) => {
      if (core.entryNameProblem(entry)) return 'unsupported-name'
      const absolute = await loc.physical(relative, family.main.path)
      let info
      let bytes
      try {
        info = await fsp.lstat(absolute)
        if (!info.isFile()) return 'unreadable'
        bytes = await fsp.readFile(absolute)
      } catch (error) { return problemOf(error) }
      if (bytes.length !== info.size) return 'changed'
      if (role === 'note' && (isFresh(relative, info.mtimeMs) || !ctx.settled(relative, statOf(info)))) return 'busy'
      files.push({ path: relative, entry, role, bytes, sha: sha256(bytes), ...statOf(info) })
      return null
    }
    const { kind, main } = family
    const plan = []
    if (kind === 'story') {
      if (!main.files.length) return { problem: 'nothing' }
      if (!await storyIsComplete(await loc.physical(main.path))) return { problem: 'unreadable' }
      for (const file of main.files) plan.push([file.path, file.entry])
    } else {
      plan.push([main.path, kind === 'markdown' ? layout.ENTRY.noteMd : kind === 'pdf' ? layout.ENTRY.documentPdf : family.side ? layout.ENTRY.sidePages : layout.ENTRY.noteFamd])
      if (family.famd) plan.push([family.famd.path, layout.ENTRY.noteFamd])
      if (kind === 'pdf') {
        for (const side of sidePagesOf(main.path)) {
          if (await exists(abs(root, side))) { plan.push([side, layout.ENTRY.sidePages]); break }
        }
      }
    }
    for (const [relative, entry] of plan) {
      const problem = await add(relative, entry, 'note')
      if (problem) return { problem }
    }
    let text = ''
    const payloadWorksheets = []
    for (const file of files) {
      if (kind === 'story') continue
      if (file.entry === layout.ENTRY.documentPdf) {
        const problem = pdfProblem(file.bytes)
        if (problem) return { problem }
        continue
      }
      if (file.entry === layout.ENTRY.noteMd ? decode(file.bytes) === null || file.bytes.includes(0) : famdProblem(file.bytes)) return { problem: 'damaged' }
      const body = file.bytes.toString('utf8')
      text += `\n${body}`
      if (file.entry !== layout.ENTRY.noteMd) payloadWorksheets.push(...worksheetsOfFamd(body))
    }
    // An empty .md says nothing by itself; beside a .famd with text it lost its own. Beside handwriting without text it is right.
    if (kind === 'markdown' && !files[0].bytes.length && !(files[1] && famdBodyIsEmpty(files[1].bytes))) return { problem: files[1] ? 'damaged' : 'empty' }
    const ids = markerIds(text, payloadWorksheets)
    if (ctx.picturesUnknown && (ids.worksheets.length || ids.ink.length)) return { problem: 'unreadable' }
    // A part of this note is excluded by itself (the sync could not bring it yet): the note waits for it.
    const parts = new Set([...ids.worksheets, ...ids.ink])
    if (ctx.missing.some((file) => parts.has(idOfFile(path.posix.basename(file))) || (kind === 'pdf' && fold(file) === fold(`${layout.PDF_SIDE_PREFIX}${main.path}.famd`)))) return { problem: 'busy' }
    for (const id of ids.worksheets) for (const file of ctx.worksheets.get(id) ?? []) {
      const problem = await add(file.path, `${layout.ENTRY.pictures}${file.name}`, 'worksheet')
      if (problem) return { problem }
    }
    for (const id of ids.ink) for (const file of ctx.assets.get(id) ?? []) {
      const problem = await add(file.path, `${layout.ENTRY.assets}${file.name}`, 'asset')
      if (problem) return { problem }
    }
    // The files are read one after the other: a family that was written meanwhile is not one version of the note.
    for (const file of files) {
      const now = await statIfThere(await loc.physical(file.path, main.path))
      if (!now || now.size !== file.size || Math.floor(now.mtimeMs) !== file.mtimeMs) return { problem: 'changed' }
    }
    return { files, worksheetIds: ids.worksheets, away }
  }

  const forgetArchive = (ctx, name) => {
    ctx.names.delete(name)
    if (ctx.archives.get(fold(name)) === name) ctx.archives.delete(fold(name))
  }

  /** Null: damaged or of a newer version. Throws when it is not there: every caller saw it before. */
  const openArchive = async (file) => {
    try {
      const { archive } = await store.readFanoteFile(file)
      if (archive.readOnly || !archive.kind) return null
      const entries = await archive.readAll()
      return archive.warnings.length ? null : { archive, entries }
    } catch (error) { return ifDamaged(null)(error) }
  }

  /** The archive the app shows under the note's old path, once its loose files are gone; null when there is none. */
  const archiveOfPath = async (ctx, family, item) => {
    const name = archiveName(family.dir, family.stem)
    const listed = ctx.names.has(name) ? name : ctx.archives.get(fold(name))
    if (!listed) return null
    if (listed === item.target) return listed
    const opened = await openArchive(await ctx.loc.physical(listed, family.main.path))
    return opened && fold(layout.logicalPathFor(listed, opened.archive.kind, opened.archive.manifest.legacyExtension) ?? '') === fold(family.main.path) ? listed : null
  }

  /**
   * Where a note goes. `{ covered }`: an archive of this note holds these files already (another device's import that
   * the sync brought, a killed run, an old copy that came back), so only the originals go. Else `{ name }`, free now:
   *   X.fanote                                for the first note of the stem
   *   X (PDF).fanote, X (PDF 2).fanote, ...   for another one, or when X.fanote is a different kind of note
   * `{ join }`: handwriting that belongs into an archive which has none (joinFor).
   *   X (Konflikt alte Datei <hash> <date>)   beside an archive of the same kind with other content: an edited old
   *                                           file. <hash> is of the old files, <date> the archive's creation date:
   *                                           both are the same on every device, and the conflicts page knows the form.
   */
  const targetFor = async (ctx, family, files) => {
    const { root, loc, archives } = ctx
    const { dir, stem, kind, main } = family
    const notes = files.filter((file) => file.role === 'note')
    const note = new Map(notes.map((file) => [file.entry, file.bytes]))
    const extension = kind === 'markdown' ? main.extension.toLowerCase() : null
    const physical = (name) => loc.physical(name, main.path)
    const listed = (name) => (ctx.names.has(name) ? name : archives.get(fold(name)))
    const sameKind = (opened) => opened.archive.kind === kind
      && (kind !== 'markdown' || (opened.archive.manifest.legacyExtension ?? '.md').toLowerCase() === extension)
    const covers = (opened) => {
      // A .famd alone may be what a killed run left of a Markdown or PDF note; anything else has to be the same kind.
      if (kind !== 'famd' && !sameKind(opened)) return false
      return [...note].every(([entry, bytes]) => opened.entries.has(entry) && sameEntry(entry, bytes, opened.entries.get(entry)))
    }
    const digest = sha256([...note].sort(([a], [b]) => (a < b ? -1 : 1)).map(([entry]) => `${entry}\0${files.find((file) => file.entry === entry).sha}\n`).join('')).slice(0, 8)
    // Written since the scan, by another program on the same share or by the sync: an archive to look into like the others.
    for (const suffix of ['', layout.kindSuffix(kind)]) {
      const name = archiveName(dir, stem, suffix)
      const info = listed(name) ? null : await statIfThere(await physical(name))
      if (!info?.isFile() || !info.size) continue
      archives.set(fold(name), name)
      ctx.names.add(name)
    }
    const labelled = (number) => archiveName(dir, stem, layout.kindSuffix(kind, number))
    const isConflictOf = (name) => {
      const base = fold(name.slice(0, -layout.FANOTE_EXTENSION.length))
      return [...archives.values()].filter((other) => fold(other).startsWith(`${base} (konflikt `) && !other.slice(name.length - layout.FANOTE_EXTENSION.length).includes('/'))
    }
    /** Written a moment ago by another program: it may hold this very note, so the search starts again with it. */
    const appeared = (name) => {
      archives.set(fold(name), name)
      ctx.names.add(name)
      return targetFor(ctx, family, files)
    }
    const seen = new Map()
    const open = async (name) => {
      if (!seen.has(name)) seen.set(name, await openArchive(await physical(name)))
      return seen.get(name)
    }
    // Names this note can have: the plain one, its labels while they are taken, the name an earlier version gave it.
    const own = [archiveName(dir, stem)]
    for (let number = 1; number === 1 || listed(labelled(number - 1)); number += 1) own.push(labelled(number))
    const alias = ctx.aliases[main.path]
    // A conversion gave some notes a number (`X (2).fanote`), and the list that says which one cannot be read.
    if (ctx.aliasesUnknown && [...ctx.names].some((name) => fold(name).startsWith(fold(`${dir}${stem} (`)) && /^\d+\)\.fanote$/iu.test(name.slice(`${dir}${stem} (`.length)))) return { problem: 'unreadable' }
    if (typeof alias === 'string' && layout.isFanotePath(alias) && layout.splitPath(alias).dir === dir) own.push(alias)
    for (const name of own.flatMap((item) => [...(listed(item) ? [listed(item)] : []), ...isConflictOf(item)])) {
      const opened = await open(name)
      if (opened && covers(opened)) return { covered: name, opened }
    }
    // An old task list or calendar beside its archive: its entries go into that one (looseLists.ts). A copy of its own only
    // when the renderer found that exactly these bytes cannot be united.
    if (layout.isListFile(main.path) && listed(own[0]) && ctx.listCopies[main.path] !== files.find((file) => file.path === main.path).sha) return { problem: 'busy' }
    if (kind === 'famd') {
      const join = await joinFor(ctx, family, files)
      if (join) return join
    }
    for (let number = family.plain ? 0 : 1; number < 1000; number += 1) {
      const name = number === 0 ? own[0] : labelled(number)
      // Not the first note of the stem, but X.fanote is its kind all the same: it was imported before the other one.
      const first = number === 1 && !family.plain && !family.twin && listed(own[0]) ? await open(listed(own[0])) : null
      const taken = first && sameKind(first) ? listed(own[0]) : listed(name)
      if (!taken) {
        const file = await physical(name)
        const info = await statIfThere(file)
        if (!info) return { name }
        // An empty file a killed writer reserved on a drive without hard links: it holds nothing, the name is free.
        if (info.isFile() && info.size === 0 && Math.abs(cfg.now() - info.mtimeMs) >= cfg.quietMs) { await fsp.unlink(file); return { name } }
        if (info.isFile() && info.size === 0) return { problem: 'busy' }
        if (info.isFile()) return appeared(name)
        continue
      }
      const opened = await open(taken)
      if (!opened) {
        const info = await statIfThere(await physical(taken))
        if (info?.size === 0 && taken === name) {
          if (Math.abs(cfg.now() - info.mtimeMs) < cfg.quietMs) return { problem: 'busy' }
          await fsp.unlink(await physical(taken))
          forgetArchive(ctx, taken)
          return { name }
        }
        continue // unreadable: somebody else's, the next name
      }
      if (!sameKind(opened)) continue
      const base = taken.slice(dir.length, -layout.FANOTE_EXTENSION.length)
      for (let copy = 1; copy < 1000; copy += 1) {
        const conflict = conflictName(dir, base, digest, opened.archive.manifest.created, copy)
        if (listed(conflict)) continue
        return await exists(await physical(conflict)) ? appeared(conflict) : { name: conflict, conflict: true }
      }
    }
    return { problem: 'no-name' }
  }

  /** Backs up one original. Never replaces a backup of other content: that file gets a name of its own, recorded. */
  const backUp = async (ctx, item, file) => {
    const source = await ctx.loc.physical(file.path, item.mainPath)
    for (let number = 1; number < 1000; number += 1) {
      const name = number === 1 ? file.path : `.alt-${number}/${file.path}`
      const target = path.join(backupDir(ctx.root, ctx.id), ...name.split('/'))
      const keep = () => { if (number > 1) item.backupNames = { ...(item.backupNames ?? {}), [file.path]: name } }
      if (await exists(target)) {
        if (await hashFileStreaming(target) !== file.sha) continue
        keep()
        return { target, made: false }
      }
      await makeFolders(path.dirname(target))
      // From the bytes that were read and go into the archive, not from the file, which may have moved on. Never a hard link:
      // what a program writes into the original until it goes (after a kill that can be days) must not reach the backup.
      const temporary = temporaryBeside(target)
      try {
        const handle = await fsp.open(temporary, 'wx', 0o600)
        try { await handle.writeFile(file.bytes); await handle.sync() } finally { await handle.close() }
        if (await hashFileStreaming(temporary) !== file.sha) throw errorOf('backup-mismatch', `Backup of ${file.path} does not match`)
        await fsp.utimes(temporary, new Date(file.mtimeMs), new Date(file.mtimeMs)).catch(() => {})
        // "Convert back" gives the note the rights its backup has.
        await fsp.stat(source).then((info) => fsp.chmod(temporary, info.mode & 0o777)).catch(() => {})
        await fsp.rename(temporary, target)
      } finally { await fsp.rm(temporary, { force: true }).catch(() => {}) }
      if (await hashFileStreaming(target) !== file.sha) { await fsp.unlink(target); throw errorOf('changed', `${file.path} changed`) }
      await syncDirectory(path.dirname(target))
      keep()
      return { target, made: true }
    }
    throw errorOf('no-name', `No free backup name for ${file.path}`)
  }

  const tidyLeaving = async (root, id) => {
    await pruneEmptyDirs(leavingDir(root, id))
    // With a backup folder elsewhere, the folders around it exist only for this.
    if (!ownBackups(root)) for (const directory of [path.dirname(leavingDir(root, id)), abs(root, BACKUP_ROOT)]) await fsp.rmdir(directory).catch(() => {})
  }

  /**
   * How many parts of a path are folders that are there whatever we do. Those below come and go with their files: the folders
   * of a story, and of side pages in `.fanotes`.
   */
  const lastingParts = (relative) => {
    const parts = relative.split('/')
    const story = parts.findIndex((part) => part.toLowerCase().endsWith('.story'))
    return parts[0] === INTERNAL ? 1 : story >= 0 ? story : parts.length - 1
  }

  /**
   * Never replaces a file: a name taken meanwhile leaves the version in the backup folder. So does a folder that is not
   * there: made anew, it would be on the disk under a share that is away. The next run tries again.
   */
  const putBack = async (from, to, relative) => {
    try {
      const names = to.split(path.sep)
      if (!await exists(names.slice(0, names.length - (relative.split('/').length - lastingParts(relative))).join(path.sep) || path.sep)) return false
      return await moveExclusive(from, to) === 'moved'
    } catch { return false }
  }

  /**
   * Removes originals, all or none: hashed in place, renamed into the backup folder, hashed there (a save between the
   * two is seen), then deleted. On another drive (a linked folder) the file is hashed and deleted in place.
   * Returns 'removed', 'changed' or 'locked'.
   */
  const removeOriginals = async (ctx, item, files, { arrived = null, away = null } = {}) => {
    // A folder of its own each time: what could not be put back once is never replaced by a later removal.
    const leaving = path.join(leavingDir(ctx.root, ctx.id), crypto.randomBytes(4).toString('hex'))
    const todo = []
    let missing = 0
    for (const file of files) {
      const source = await ctx.loc.physical(file.path, item.mainPath)
      const hash = await hashFileStreaming(source).catch((error) => (error?.code === 'ENOENT' ? 'gone' : null))
      // Deleted meanwhile, or imported by another program that works on the same share: there is nothing to remove.
      if (hash === 'gone') { missing += 1; continue }
      if (hash !== file.sha) return 'changed'
      todo.push({ file, source, aside: path.join(leaving, ...file.path.split('/')) })
    }
    // Some are there and some are not: they can lie on two drives, and one of them is away. Then the archive may be on the
    // disk underneath as well, and `exists` below would find it there. The next run settles what is left.
    if (missing && (todo.length || await away?.())) return 'changed'
    const moved = []
    const inPlace = []
    const setAside = async () => {
      for (const entry of todo) {
        try {
          await makeFolders(path.dirname(entry.aside))
          await renameWithRetry(entry.source, entry.aside)
          moved.push(entry)
        } catch (error) {
          if (error?.code === 'EXDEV') inPlace.push(entry)
          else if (error?.code === 'ENOENT') continue
          else if (LOCKED.has(error?.code)) return 'locked'
          else throw error
        }
      }
      for (const entry of moved) {
        const hash = await hashFileStreaming(entry.aside).catch((error) => (error?.code === 'ENOENT' ? 'gone' : null))
        if (hash !== 'gone' && hash !== entry.file.sha) return 'changed'
      }
      // Programs without our lock: what came between the last look and the move would stay behind without its note.
      if (await arrived?.()) return 'changed'
      // The originals are from the vault itself. If the archive was written while a share was away, it is on the disk
      // underneath and not in the vault.
      if (item.target && todo.length && !await exists(await ctx.loc.physical(item.target, item.mainPath))) throw errorOf('EAGAIN', `${item.target} is not there now`)
      const gone = []
      // A linked folder on another drive: no rename into the backup folder, so a save in the microseconds between the
      // hash and the unlink goes unseen. The version before it is in the backup.
      for (const entry of inPlace) {
        const same = await hashFileStreaming(entry.source).catch(() => null) === entry.file.sha
        const removed = same && await fsp.unlink(entry.source).then(() => true, () => false)
        if (removed) { gone.push(entry); continue }
        for (const before of gone) {
          try {
            const handle = await fsp.open(before.source, 'wx', 0o600)
            try { await handle.writeFile(before.file.bytes ?? await fsp.readFile(before.file.backup)); await handle.sync() } finally { await handle.close() }
          } catch (error) { cfg.log('fanote import: a file could not be put back, it is in the backup', { path: before.file.path, error: String(error?.message || error) }) }
        }
        return same ? 'locked' : 'changed'
      }
      return 'removed'
    }
    const putAllBack = async () => {
      for (const entry of moved.reverse()) if (!await putBack(entry.aside, entry.source, entry.file.path)) cfg.log('fanote import: a file could not be put back, this version stays in the backup folder', { path: entry.file.path })
    }
    let outcome
    try { outcome = await setAside() } catch (error) {
      // Whatever failed in between decided nothing: the originals go back before anybody hears of it.
      await putAllBack()
      throw error
    }
    if (outcome !== 'removed') { await putAllBack(); return outcome }
    for (const entry of moved) await fsp.unlink(entry.aside).catch(() => {}) // a copy that stays is in the backup folder
    await tidyLeaving(ctx.root, ctx.id).catch(() => {}) // the originals are gone, whatever becomes of the empty folders
    ctx.removed.push(...files.map((file) => file.path))
    return 'removed'
  }

  /**
   * The typed note a `.famd` without a file of its own belongs to: an archive of exactly this name. The app wrote ink and
   * text boxes of such notes beside the archive (fanote-companion.cjs). Null: the `.famd` is a note by itself, or a PDF's.
   * `{ problem: 'unclear' }`: it may as well be that of a PDF of this name. It stays loose, unless an archive has it already.
   */
  const noteOfCompanion = async (ctx, family) => {
    if (family.kind !== 'famd' || family.side) return null
    const file = await ctx.loc.physical(family.main.path)
    const text = await fsp.readFile(file, 'utf8')
    if (family.waits) {
      const pdf = await joinFor(ctx, family, [{ bytes: Buffer.from(text), size: family.main.size }])
      return pdf && pdf.problem !== 'unclear' ? null : { problem: 'unclear' }
    }
    const noteAt = async (name) => {
      const archiveFile = await ctx.loc.physical(name, family.main.path)
      const info = await statIfThere(archiveFile)
      if (!info && ctx.names.has(name)) throw errorOf('ENOENT', `${name} is not there now`)
      return info?.isFile() && info.size ? { archiveFile, summary: await peekSure(archiveFile) } : null
    }
    const found = (name, { kind, legacyExtension }) => ({ name, path: layout.logicalPathFor(name, kind, legacyExtension) })
    // The text went into an archive of another name because X.fanote was taken: this device has a record, and the text is the same.
    ctx.history ??= await historyOf(ctx.root)
    const plain = archiveName(family.dir, family.stem)
    for (const { item } of ctx.history) {
      const { dir, stem } = splitStem(item.mainPath)
      if (item.kind !== 'markdown' || dir !== family.dir || stem !== family.stem || fold(item.target) === fold(plain) || !ctx.names.has(item.target)) continue
      const there = await noteAt(item.target)
      if (there?.summary.kind !== 'markdown' || there.summary.error || there.summary.readOnly) continue
      const held = (await openArchive(there.archiveFile))?.entries.get(layout.ENTRY.noteMd)
      if (held && claimsInk(text, decode(held) ?? '')) return found(item.target, there.summary)
    }
    const claimed = await textArchiveOf(ctx.loc, family.main.path, text, ctx.names)
    if (claimed && fold(claimed) !== fold(plain)) {
      const { summary } = await noteAt(claimed) ?? {}
      if (summary?.kind === 'markdown' && !summary.error && !summary.readOnly) return found(claimed, summary)
    }
    const there = await noteAt(plain)
    if (!there) return null
    const { summary } = there
    // Damaged, or of a newer version: it may be the note of this handwriting, which the app still shows from here.
    if (summary.error || !summary.kind || (summary.readOnly && summary.kind === 'markdown')) return { problem: 'unreadable' }
    if (summary.kind !== 'markdown') return null
    // A PDF of this name is an archive too: the rule for loose notes (11.3), the text it was written with, else the PDF.
    if (!await ofTextArchive(ctx.loc, family.main.path, text, ctx.names)) {
      const pdf = await joinFor(ctx, family, [{ bytes: Buffer.from(text), size: family.main.size }])
      // Also when it has to wait for the PDF.
      if (pdf && pdf.problem !== 'unclear') return null
      // Written on a PDF that was imported here and has other handwriting by now: not a drawing of the text either.
      if (famdOnPdf(text) && ctx.history.some(({ item }) => item.kind === 'pdf' && ctx.names.has(item.target) && splitStem(item.mainPath).dir === family.dir && splitStem(item.mainPath).stem === family.stem)) return null
      if (famdOnPdf(text) || await pdfConverted(ctx.root, ctx.loc, ctx.names, ctx.history)(family.dir, family.stem)) return { problem: 'unclear' }
    }
    return found(ctx.names.has(plain) ? plain : ctx.archives.get(fold(plain)) ?? plain, summary)
  }

  /**
   * Puts the loose handwriting of a typed note into the note's archive; a version that cannot be united becomes a
   * visible conflict copy before that. Returns what `importLocked` returns.
   */
  const settleCompanion = async (ctx, family, files, { name }, away) => {
    const archiveFile = await ctx.loc.physical(name, family.main.path)
    const left = (reason) => ({ outcome: 'left', reason })
    const info = await fsp.lstat(archiveFile)
    if (Math.abs(cfg.now() - info.mtimeMs) < cfg.quietMs) return left('busy')
    const before = await store.readFanoteFile(archiveFile).catch(ifDamaged(null))
    if (!before || before.archive.readOnly || before.archive.warnings.length || before.archive.kind !== 'markdown') return left('unreadable')
    const { archive } = before
    const { manifest } = archive
    const entries = await archive.readAll()
    const loose = files.find((file) => file.role === 'note')
    let plan
    try { plan = planCompanion({ loose: loose.bytes, held: entries.get(layout.ENTRY.noteFamd) ?? null, markdown: entries.get(layout.ENTRY.noteMd) ?? Buffer.alloc(0) }) } catch { return left('damaged') }
    const size = info.size * 2 + loose.size * 3 + 1024 * 1024
    const free = await cfg.freeBytes(ctx.root)
    if (free < size) throw Object.assign(errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.'), { needed: size, free })
    const { parseFamd } = require('./famd.cjs')
    const looseDocument = parseFamd(decode(loose.bytes), { unpack: false })
    const modified = looseDocument.payload?.updatedAt
    // The pictures the handwriting shows go with it. What the archive has already stays as it is there.
    const withPictures = (content) => { for (const file of files) if (file !== loose && !content.has(file.entry)) content.set(file.entry, new Uint8Array(file.bytes)); return content }
    const next = plan.next ? withPictures(new Map(entries).set(layout.ENTRY.noteFamd, new Uint8Array(plan.next))) : null
    const nextBytes = next ? await rebuilt(archive, next, modified) : null
    let copy = null
    if (plan.copy === 'held') copy = { bytes: before.bytes, entries, famd: entries.get(layout.ENTRY.noteFamd) }
    if (plan.copy === 'loose') {
      const content = withPictures(new Map(entries).set(layout.ENTRY.noteFamd, new Uint8Array(loose.bytes)))
      // The text it was written with, when it is another one.
      if (String(looseDocument.markdown || '').trim()) content.set(layout.ENTRY.noteMd, new Uint8Array(Buffer.from(looseDocument.markdown, 'utf8')))
      copy = { bytes: await rebuilt(archive, content, modified), entries: content, famd: loose.bytes }
    }
    for (const bytes of [nextBytes, copy?.bytes]) if (bytes && tooLarge(ctx, bytes)) return left('too-large')
    const taken = files.filter((file) => file === loose || (next ?? entries).has(file.entry) && sameEntry(file.entry, file.bytes, (next ?? entries).get(file.entry)))
    const item = {
      mainPath: family.main.path, kind: family.kind, target: name, companion: true, adopted: true,
      legacy: Object.fromEntries(taken.map((file) => [file.path, file.sha])),
      sizes: Object.fromEntries(taken.map((file) => [file.path, file.size])),
      entries: Object.fromEntries(taken.map((file) => [file.entry, file.path])),
      keep: taken.filter((file) => file.role === 'asset').map((file) => file.path),
      created: manifest.created, modified: modified ?? manifest.modified,
    }
    const putCopy = async (state) => {
      const { dir } = layout.splitPath(name)
      const digest = sha256(copy.famd).slice(0, 8)
      item.conflict = true
      for (let number = 1; number < 1000; number += 1) {
        const target = conflictName(dir, name.slice(dir.length, -layout.FANOTE_EXTENSION.length), digest, manifest.created, number)
        const file = await ctx.loc.physical(target, family.main.path)
        item.target = target
        if (await exists(file)) {
          // Of a run that was killed right after, or of another device.
          const there = (await openArchive(file))?.entries
          if ([layout.ENTRY.noteMd, layout.ENTRY.noteFamd].every((entry) => there?.has(entry) && copy.entries.has(entry) && sameEntry(entry, copy.entries.get(entry), there.get(entry)))) return true
          continue
        }
        cfg.onWriting(ctx.root, [target, layout.logicalPathFor(target, manifest.kind, manifest.legacyExtension) ?? target])
        const { sha256: sha } = await store.writeFanoteFile(file, copy.bytes, { exclusive: true, expectedEntries: copy.entries })
        state.written = { file, sha }
        ctx.archives.set(fold(target), target)
        ctx.names.add(target)
        return true
      }
      return false
    }
    const stays = await carryOut(ctx, item, {
      taken, originals: [loose], away,
      place: async (state) => {
        if (copy && !await putCopy(state)) return { problem: 'no-name' }
        if (next) {
          const { problem } = await writeInto(ctx, name, archiveFile, modified, (now) => (now.sha256 === before.sha256 ? next : null))
          if (problem) return { problem }
          // From here on the archive has the handwriting and its conflict copy stays: the next run finds both and only removes the loose file.
          state.written = null
        } else if (await hashFileStreaming(archiveFile) !== before.sha256) return { problem: 'changed' }
        const wanted = [...next ?? entries].map(([entry, bytes]) => [entry, sha256(bytes)])
        return { file: archiveFile, holds: (held) => wanted.every(([entry, sha]) => held.has(entry) && sha256(held.get(entry)) === sha) }
      },
    })
    return stays ?? { outcome: item.conflict ? 'imported' : 'duplicate', conflict: Boolean(item.conflict), renamed: null, reread: name }
  }

  /**
   * What a killed run left of a note cannot be settled now, because the drive fails: every note of that name waits, and
   * the folder of that run stays open for the next one.
   */
  const waitWith = (ctx, relative, error) => {
    if (MISSING.has(error?.code)) return // somebody else took it: there is nothing left to finish
    if (!isDriveError(error)) throw error
    cfg.log('fanote import: a note of an interrupted run waits', { path: relative, error: String(error.message || error) })
    const { dir, stem } = splitStem(relative.replace(/(\.story)\/.*$/iu, '$1'))
    ctx.waiting.add(fold(`${dir}${stem}`))
  }

  /** The log of an earlier run, remembered as it was read: what is decided with it is compared with a second look. */
  const logOf = async (ctx, id) => {
    const items = await readLog(ctx.root, id)
    ctx.logs.set(id, JSON.stringify(items))
    return items
  }

  /** The record of a run that imported nothing: no empty backup stays behind (a version that had to be kept does, with its folder). */
  const dropRecord = async (root, id) => {
    const folder = backupDir(root, id)
    await fsp.rm(path.join(folder, BACKUP_INFO), { force: true })
    await fsp.rm(path.join(folder, IMPORT_LOG), { force: true })
    await pruneEmptyDirs(folder)
  }

  /** Files a killed run had set aside: gone when the backup holds them, else (edited at that moment) back in the vault. */
  const settleLeaving = async (ctx, id) => {
    const base = leavingDir(ctx.root, id)
    const backups = new Map()
    for (const item of await logOf(ctx, id)) for (const [relative, sha] of Object.entries(item.legacy)) backups.set(relative, { item, sha, name: item.backupNames?.[relative] ?? relative })
    // An import that was taken back, but could not write that down: its archive is there without this file.
    const takenBack = async ({ item }, relative) => {
      const entry = Object.keys(item.entries ?? {}).find((name) => item.entries[name] === relative)
      const opened = await openArchive(await ctx.loc.physical(item.target, item.mainPath)).catch(unlessMissing(null))
      return Boolean(entry && opened) && (!opened.entries.has(entry) || (Boolean(item.replaced) && sha256(opened.entries.get(entry)) === item.replaced))
    }
    const walk = async (directory, prefix) => {
      for (const entry of await fsp.readdir(directory, { withFileTypes: true }).catch(() => [])) {
        const file = path.join(directory, entry.name)
        const relative = `${prefix}${entry.name}`
        if (entry.isDirectory()) { await walk(file, `${relative}/`); continue }
        const known = backups.get(relative)
        try {
          const sha = await hashFileStreaming(file)
          if (known?.sha === sha && await hashFileStreaming(path.join(backupDir(ctx.root, id), ...known.name.split('/'))).catch(() => null) === sha && !await takenBack(known, relative)) await fsp.unlink(file).catch(() => {}) // still locked: with the next run
          else if (!ctx.loc.offlineUnder(relative)) await putBack(file, await ctx.loc.physical(relative), relative)
        } catch (error) { waitWith(ctx, relative, error) } // it stays set aside
      }
    }
    for (const turn of await fsp.readdir(base).catch(() => [])) await walk(path.join(base, turn), '')
    await tidyLeaving(ctx.root, id)
  }

  /**
   * A note whose removal a kill cut short: the rest of its originals goes now. Left alone, what remains of it would be
   * taken for a note of its own, or a .famd for the companion of another note of the same stem.
   */
  const finishRemovals = async (ctx, id, prefixes) => {
    for (const item of await logOf(ctx, id)) {
      const files = Object.entries(item.legacy).filter(([relative]) => !item.keep.includes(relative) && !relative.startsWith(WORKSHEETS_PREFIX))
        .map(([relative, sha]) => ({ path: relative, sha, backup: path.join(backupDir(ctx.root, id), ...(item.backupNames?.[relative] ?? relative).split('/')) }))
      if (ctx.loc.offlineUnder(item.mainPath) || files.some((file) => underPrefix(file.path, prefixes))) continue
      try {
        const there = []
        for (const file of files) if (await exists(await ctx.loc.physical(file.path, item.mainPath))) there.push(file)
        if (!there.length || there.length === files.length) continue
        const opened = await openArchive(await ctx.loc.physical(item.target, item.mainPath)).catch(unlessMissing(null))
        if (opened?.archive.manifest.contentHash !== item.contentHash) continue
        for (const file of there) if (!await cfg.isBusy(file.path)) await cfg.withNoteLock([file.path], () => removeOriginals(ctx, item, [file]))
        if (item.kind === 'story') await pruneEmptyDirs(await ctx.loc.physical(item.mainPath))
      } catch (error) { waitWith(ctx, item.mainPath, error) }
    }
  }

  /** The unfinished folder of a run that still works on the same share: another program's, on this computer or not. */
  const belongsToOther = ({ writer, createdAt }) => {
    if (!writer || Math.abs(cfg.now() - Date.parse(createdAt)) > 86_400_000) return false
    if (writer.host !== os.hostname()) return true
    if (writer.pid === process.pid) return false
    try { process.kill(writer.pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
  }

  const previewOf = async (ctx, family, name, entries) => {
    if (!cfg.renderPreview) return null
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(() => cfg.renderPreview({ kind: family.kind, title: path.posix.basename(name, layout.FANOTE_EXTENSION), logicalPath: family.main.path, target: name, entries, root: ctx.root })),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), cfg.previewBudgetMs) }),
      ]) || null
    } catch { return null } finally { clearTimeout(timer) }
  }

  /** The backup folder of this run, made with the first note that needs it; a killed run's folder is used again. */
  const openBackup = async (ctx) => {
    if (ctx.info) return
    ctx.id = newMigrationId()
    ctx.info = { id: ctx.id, kind: 'import', createdAt: new Date(cfg.now()).toISOString(), device: cfg.deviceName, writer: { host: os.hostname(), pid: process.pid } }
    await writeJsonAtomic(path.join(backupDir(ctx.root, ctx.id), BACKUP_INFO), ctx.info)
  }

  /**
   * The list of old names answered with an error of the drive: once in a run, the note at hand waits like for any other file.
   * Again: nothing can go without its entry, the run ends here. A damaged list always ends it.
   */
  const withList = async (ctx, work) => {
    try { return await work() } catch (error) {
      if (error?.code !== UNREADABLE || !isFileError(error.cause) || (ctx.listFailures += 1) > 1) throw error
      throw error.cause
    }
  }

  /** What the run is about to write, for `olderTry` after a kill. */
  const logTry = (ctx, item, sha) => fsp.appendFile(path.join(backupDir(ctx.root, ctx.id), IMPORT_LOG), `\n${JSON.stringify({ trying: item.mainPath, target: item.target, sha })}\n`, { mode: 0o600 })

  /**
   * After a kill: the archive this run wrote for an older version of the same old file, which was edited before the run went
   * on (`item` is the edited one, under a Konflikt name). The old name must not lead there: a share would send the older text.
   */
  const olderTry = async (ctx, item) => {
    if (!ctx.resumed) return null
    const name = `${item.target.slice(0, item.target.lastIndexOf(' (Konflikt '))}${layout.FANOTE_EXTENSION}`
    const sha = await hashFileStreaming(await ctx.loc.physical(name, item.mainPath)).catch(unlessMissing(null))
    const log = await textOf(path.join(backupDir(ctx.root, ctx.id), IMPORT_LOG))
    return sha && log.split('\n').includes(JSON.stringify({ trying: item.mainPath, target: name, sha })) ? name : null
  }

  /** Imports one note under its lock. Returns `{ outcome: 'imported' | 'duplicate' | 'left', reason? }`. */
  const importLocked = async (ctx, family, note = null) => {
    if (note?.problem && note.problem !== 'unclear') return { outcome: 'left', reason: note.problem }
    const read = await readFamily(ctx, family)
    if (read.problem) return { outcome: 'left', reason: read.problem }
    const { files } = read
    const noteFiles = files.filter((file) => file.role === 'note')
    if (!ctx.explicit && convertedBack(ctx.journal, family.main.path, Object.fromEntries(noteFiles.map((file) => [file.path, file.sha])))) return { outcome: 'left', reason: 'converted-back' }
    if (note && !note.problem) return settleCompanion(ctx, family, files, note, read.away)
    const target = family.side ? await joinFor(ctx, family, files) ?? { problem: 'nothing' } : await targetFor(ctx, family, files)
    if (note?.problem && !target.covered) return { outcome: 'left', reason: note.problem }
    if (target.problem) return { outcome: 'left', reason: target.problem }
    // Only what a new archive needs: a leftover of an imported story may have lost its story.json already.
    if (target.name && family.kind === 'story') {
      const index = files.find((file) => file.entry === core.ENTRY_STORY_JSON)
      try { if (!index) throw new Error('no story.json'); JSON.parse(decode(index.bytes)) } catch { return { outcome: 'left', reason: 'damaged' } }
    }
    const entries = new Map(files.map((file) => [file.entry, new Uint8Array(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength)]))
    if (target.conflict) {
      // The first import took the loose pictures of this note away: the archive beside it still has them.
      const present = new Set([...entries.keys()].map((entry) => idOfFile(entry.slice(layout.ENTRY.pictures.length))))
      const beside = ctx.archives.get(fold(archiveName(family.dir, family.stem)))
      const opened = beside ? await openArchive(await ctx.loc.physical(beside, family.main.path)) : null
      for (const [entry, bytes] of opened?.entries ?? []) {
        if (!entry.startsWith(layout.ENTRY.pictures)) continue
        const id = idOfFile(entry.slice(layout.ENTRY.pictures.length))
        if (read.worksheetIds.includes(id) && !present.has(id)) entries.set(entry, bytes)
      }
    }
    if (target.name) {
      const bytes = [...entries.values()].reduce((sum, data) => sum + data.length, 0)
      if (bytes > Math.min(ctx.maxArchiveBytes || Infinity, store.MAX_ARCHIVE_BYTES)) return { outcome: 'left', reason: 'too-large' }
    }
    // Of a note an archive holds already, only the files that are in it count as backed up by it.
    // A picture an archive has in another version stays loose.
    const taken = target.name ? files : files.filter((file) => {
      const there = target.opened.entries.get(file.entry)
      return file.role === 'note' || (there ? sameEntry(file.entry, file.bytes, there) : Boolean(target.join))
    })
    const births = taken.filter((file) => file.role !== 'asset' && file.birthtimeMs > 0).map((file) => file.birthtimeMs)
    const mtimes = taken.filter((file) => file.role !== 'asset').map((file) => file.mtimeMs)
    const item = {
      mainPath: family.main.path, kind: family.kind, target: target.covered ?? target.join ?? target.name,
      legacy: Object.fromEntries(taken.map((file) => [file.path, file.sha])),
      sizes: Object.fromEntries(taken.map((file) => [file.path, file.size])),
      entries: Object.fromEntries(taken.map((file) => [file.entry, file.path])),
      keep: taken.filter((file) => file.role === 'asset').map((file) => file.path),
      ...(family.kind === 'markdown' && family.main.extension !== '.md' ? { legacyExtension: family.main.extension } : {}),
      ...(target.covered || target.join ? { adopted: true } : {}),
      // It is a part of the note in that archive, which has an entry of its own (see addToOldJournal). Also when the
      // archive has it already (a run killed after it was written): undoing it alone would take the whole note away.
      ...(target.join || family.side || (target.covered && family.kind === 'famd' && target.opened.archive.kind !== 'famd') ? { companion: true } : {}),
      ...(target.conflict ? { conflict: true } : {}),
      ...(target.join && target.replaces ? { replaced: target.replaces } : {}),
      created: new Date(Math.min(...births, ...mtimes)).toISOString(),
      modified: new Date(Math.max(...mtimes)).toISOString(),
    }
    // Which file it was, for a share dialog that is open now (share-source.cjs). It goes only while it still has the bytes read above.
    const mark = family.kind === 'story' ? null : await ctx.loc.physical(family.main.path).then(fileMark).catch(() => null)
    if (mark) item.mark = mark
    const own = new Set(files.map((file) => file.path))
    const known = { has: (relative) => own.has(relative) || ctx.scanned.has(relative) }
    /** Something that belongs to this note came since it was read: it stays loose, and the next run imports it whole. */
    const arrived = async () => {
      const file = family.side ? null : await arrivedFile({
        root: ctx.root, loc: ctx.loc, kind: family.kind, mainPath: family.main.path, entries: item.entries, known, readAs: (relative) => ctx.scannedFolded.has(fold(relative)), converted: () => pdfConverted(ctx.root, ctx.loc, null, ctx.history)(family.dir, family.stem),
        has: async (relative) => (await statIfThere(await ctx.loc.physical(relative, family.main.path)))?.isFile() === true,
      })
      if (file) cfg.log('fanote import: a file of the note came meanwhile, the next run imports both', { path: family.main.path, file })
      return file !== null
    }
    const place = async (state) => {
      const archiveFile = await ctx.loc.physical(item.target, family.main.path)
      // A new archive is compared with the hashes of the originals; one that was there may say the same in other bytes.
      const holds = (held) => taken.every((file) => held.has(file.entry) && (target.name ? sha256(held.get(file.entry)) === file.sha : sameEntry(file.entry, file.bytes, held.get(file.entry))))
      if (target.join) {
        const { problem, joined } = await writeInto(ctx, target.join, archiveFile, files[0].mtimeMs, (now) => {
          if (!target.belongs(now)) return null
          for (const file of taken) {
            const there = now.entries.get(file.entry)
            const replaced = target.replaces !== null && file.entry === target.entry
            if (there && !replaced && !sameEntry(file.entry, file.bytes, there)) return null
            if (!there || replaced) now.entries.set(file.entry, new Uint8Array(file.bytes))
          }
          return now.entries
        }, target.replaces === null ? null : (before) => keepArchive(ctx, target.join, before))
        if (problem) return { problem }
        state.joined = joined
      }
      if (target.name) {
        const rendered = await previewOf(ctx, family, target.name, entries)
        if (await arrived()) return { problem: 'changed' }
        entries.set(layout.ENTRY.preview, rendered ?? store.placeholderPreviewPdf())
        const { bytes } = await cfg.writeFanote({
          kind: family.kind,
          title: path.posix.basename(target.name, layout.FANOTE_EXTENSION),
          created: item.created,
          modified: item.modified,
          generator: store.generatorFor(cfg.appVersion),
          entries,
          preview: rendered ? 'current' : { source: store.PLACEHOLDER_PREVIEW_SOURCE },
          ...(item.legacyExtension ? { legacyExtension: item.legacyExtension } : {}),
        })
        if (ctx.maxArchiveBytes && bytes.length > ctx.maxArchiveBytes) return { problem: 'too-large' }
        cfg.onWriting(ctx.root, [target.name, layout.logicalPathFor(target.name, family.kind, item.legacyExtension) ?? target.name])
        await logTry(ctx, item, sha256(bytes))
        const { sha256: sha } = await store.writeFanoteFile(archiveFile, bytes, { exclusive: true, expectedEntries: entries })
        state.written = { file: archiveFile, sha }
        ctx.archives.set(fold(target.name), target.name)
        ctx.names.add(target.name)
      }
      return { file: archiveFile, holds }
    }
    const stays = await carryOut(ctx, item, { taken, originals: noteFiles, place, arrived, away: read.away })
    if (stays) return stays
    if (family.kind === 'story') await pruneEmptyDirs(await ctx.loc.physical(family.main.path)).catch(() => {})
    // Handwriting or side pages of a note: no note more than before, but an open one has to be read again.
    if (target.join || family.side) return { outcome: 'duplicate', conflict: false, renamed: null, reread: target.join ?? null }
    // The old path: another archive can have it now (open notes are read again), or the note has a new one.
    const logical = layout.logicalPathFor(item.target, family.kind, item.legacyExtension)
    const reread = logical === family.main.path || target.conflict || target.covered ? await archiveOfPath(ctx, family, item).catch(() => null) : null
    const renamed = reread || target.conflict || !logical || logical === family.main.path ? null : { from: family.main.path, to: logical }
    if (renamed) {
      const own = family.famd && family.famd !== family.main ? [{ from: family.famd.path, to: renamed.to.replace(/\.[^./]+$/u, '.famd') }] : []
      await Promise.resolve().then(() => cfg.onRenamed(ctx.root, [renamed, ...own])).catch(() => {})
    }
    return { outcome: target.covered ? 'duplicate' : 'imported', conflict: Boolean(target.conflict), renamed, reread: target.covered || target.conflict ? reread : null }
  }

  /** The note stays loose: its archive goes out of the vault again and backups nobody needs are dropped. */
  const leaveLoose = async (ctx, item, { made, written, logged, away }) => {
    // Some of its files are gone (another program on the same share imported or moved them): the archive may be the only
    // whole version in the vault now. It stays, and the next run settles what is left beside it. Also when nobody knows.
    const stillThere = async (relative) => exists(await ctx.loc.physical(relative, item.mainPath)).catch(() => false)
    // Unless the archive was written while the share of the note was away: it is on the disk underneath, and a run before the
    // share is back would take it for the note's.
    const below = written && await away().catch(() => false) && await exists(backupDir(ctx.root, ctx.id)) && await hashFileStreaming(written.file).catch(() => null) === written.sha
    if (!below) for (const relative of Object.keys(item.legacy)) if (written && !relative.startsWith(WORKSHEETS_PREFIX) && !await stillThere(relative)) return
    if (logged) await appendLog(ctx.root, ctx.id, { cancelled: item.mainPath }).catch(() => {})
    if (written) {
      // Kept, not deleted: when the original was edited in place, only this archive still has the version before.
      const aside = path.join(backupDir(ctx.root, ctx.id), 'superseded', crypto.randomBytes(4).toString('hex'), ...item.target.split('/'))
      const ours = await hashFileStreaming(written.file).catch(() => null) === written.sha
      if (ours && await moveExclusive(written.file, aside).then((how) => how === 'moved', () => false)) {
        store.forgetPeek(written.file)
        forgetArchive(ctx, item.target)
        await dropAliases(ctx.root, [item], cfg.log)
        let unchanged = true
        for (const [relative, sha] of Object.entries(item.legacy)) if (await ctx.loc.physical(relative, item.mainPath).then(hashFileStreaming).catch(() => null) !== sha) unchanged = false
        if (unchanged) await fsp.unlink(aside).catch(() => {})
      }
    }
    for (const { target, file } of made) {
      const source = ctx.loc.physical(file.path, item.mainPath)
      if (await source.then(hashFileStreaming).catch(() => null) === file.sha) await fsp.unlink(target).catch(() => {})
    }
  }

  // Worksheets --------------------------------------------------------------------------------------------------------

  /**
   * Pictures in `.fanotes/worksheets/` are stored by id and can show in several notes. The archives of this import hold
   * their own copies; the loose files go only when no note that stays in the old format still points at them.
   */
  const removeWorksheets = async (ctx) => {
    const wanted = new Map()
    for (const item of await readLog(ctx.root, ctx.id)) {
      for (const [relative, sha] of Object.entries(item.legacy)) {
        if (relative.startsWith(WORKSHEETS_PREFIX)) wanted.set(relative, { path: relative, sha, backup: path.join(backupDir(ctx.root, ctx.id), ...(item.backupNames?.[relative] ?? relative).split('/')) })
      }
    }
    if (!wanted.size) return
    const shown = new Set()
    const scan = await scanVault(ctx.root, ctx.loc)
    const texts = [...scan.files.keys()].filter((relative) => !/\.pdf$/iu.test(relative))
    for (const files of scan.stories.values()) texts.push(...files.filter((file) => /\.(?:md|json)$/iu.test(file.path)).map((file) => file.path))
    for (const relative of texts) {
      const text = await ctx.loc.physical(relative).then((file) => fsp.readFile(file, 'utf8')).catch(() => null)
      if (text === null) return // unreadable counts as showing everything
      for (const id of markerIds(text, worksheetsOfFamd(text)).worksheets) shown.add(id)
      // A damaged .famd cannot say which pictures it shows: nothing goes.
      if (/\.famd$/iu.test(relative) && famdProblem(Buffer.from(text))) return
    }
    // A folder that is not reachable may hold notes with these pictures too.
    if (ctx.loc.offline.length || scan.duplicates.length || scan.unreadable.size) return
    for (const file of wanted.values()) {
      if (shown.has(idOfFile(path.posix.basename(file.path)))) continue
      if (await hashFileStreaming(file.backup).catch(() => null) !== file.sha) continue
      await removeOriginals(ctx, { mainPath: file.path }, [file])
    }
  }

  // Run ---------------------------------------------------------------------------------------------------------------

  const looks = new Map()
  /**
   * The first look at every loose file is the scan; a file counts as settled when a look at least `settleMs` earlier saw
   * the same size and modification time. Measured with this process's own clock: a server's clock may be off.
   * A file so new that it is still too new after that wait (`quietMs`) is not waited for: it stays in this pass, and the
   * sync, which stands still meanwhile, is not held up for it.
   */
  const secondLook = async (root, scan, sidePages = []) => {
    const before = looks.get(path.resolve(root)) ?? new Map()
    const now = performance.now()
    const seen = new Map()
    for (const [relative, info] of [...scan.files, ...[...scan.stories.values()].flat().map((file) => [file.path, file]), ...sidePages.map(({ main }) => [main.path, main])]) {
      const last = before.get(relative)
      seen.set(relative, last && last.size === info.size && last.mtimeMs === info.mtimeMs ? last : { size: info.size, mtimeMs: info.mtimeMs, at: now })
    }
    looks.set(path.resolve(root), seen)
    const tooNew = new Set([...seen].filter(([relative, look]) => isFresh(relative, look.mtimeMs, cfg.settleMs)).map(([relative]) => relative))
    const youngest = Math.max(-Infinity, ...[...seen].filter(([relative]) => !tooNew.has(relative)).map(([, look]) => look.at))
    const wait = youngest + cfg.settleMs - performance.now()
    if (wait > 0) await new Promise((resolve) => { setTimeout(resolve, wait) })
    // Read right before the import. A file beside the note that the scan does not list (pdf-side) goes with the note.
    return (relative, info) => {
      const look = seen.get(relative)
      return !look || (!tooNew.has(relative) && look.size === info.size && look.mtimeMs === info.mtimeMs)
    }
  }

  const prefixesOf = (options) => {
    // Fail closed: a caller that could not find out what is shared must not import anything.
    if (!Array.isArray(options?.exclude)) throw errorOf('shares-unknown', 'The shared notes are not known.')
    return normalizePrefixes(options.exclude)
  }
  const isExcluded = (family, prefixes) => underPrefix(family.main.path, prefixes) || (family.famd !== null && underPrefix(family.famd.path, prefixes))

  /** Side pages without their PDF are nothing the user sees: they wait, and no note waits for them. */
  const notNow = (what) => (error) => {
    if (!isDriveError(error)) throw error
    cfg.log(`fanote import: ${what} cannot be read now`, { error: String(error.message || error) })
    return []
  }

  /** How many loose notes an import would look at (a walk over the names, nothing is read or written). */
  /** The handwriting the last whole run left because it is unclear whose it is: the file list shows it on its own. */
  let leftInk = new Set()

  const pending = async (root, options) => {
    const prefixes = prefixesOf(options)
    const loc = await locatorOf(root)
    const scan = withArriving(await scanVault(root, loc), cfg.arriving(root))
    const families = (await familiesOf(scan, loc, pdfConverted(root, loc, scan.archives))).filter((family) => !isExcluded(family, prefixes) && (family.kind !== 'story' || family.main.files.length > 0 || family.problem))
    const sidePages = await physicalSidePagePaths(root)
    families.push(...await leftSidePages(root, scan, prefixes, sidePages).catch(notNow('side pages')))
    const familyStamp = families.flatMap((family) => (family.kind === 'story' ? family.main.files : [family.main, ...(family.famd ? [family.famd] : [])]).map((file) => `${file.path}\0${file.size}\0${file.mtimeMs}`))
    // A page beside an included loose PDF is actionable before history knows it. Unknown internal pages with no such
    // owner stay untouched and must not reset retry identity; known leftSidePages already contribute to familyStamp.
    const representedSidePages = new Set(families.filter((family) => family.side).map((family) => family.main.path))
    const loosePdfSidePages = new Set(families.filter((family) => family.kind === 'pdf').flatMap((family) => sidePagesOf(family.main.path)))
    const sidePageStamp = await Promise.all(sidePages.map(async (relative) => {
      if (representedSidePages.has(relative) || !loosePdfSidePages.has(relative) || underPrefix(relative, prefixes)) return null
      const info = await fsp.lstat(abs(root, relative)).catch(() => null)
      if (!info?.isFile()) return null
      const stat = statOf(info)
      return `${relative}\0${stat.size}\0${stat.mtimeMs}`
    }))
    const stamp = [...familyStamp, ...sidePageStamp.filter((value) => value !== null)]
    return { notes: families.length, stamp: sha256(stamp.join('\n')), unfinished: await hasUnfinished(root) }
  }
  const hasUnfinished = async (root) => {
    for (const { id, info } of (await importFolders(root)).folders) if (info.finishedAt ? await exists(leavingDir(root, id)).catch(() => false) : !belongsToOther(info)) return true
    return false
  }

  /**
   * Imports up to `limit` notes; call it again while `more` is true. `options`:
   *   exclude           vault paths in a share (required, [] when there are none); `Mit mir geteilt` always. Also files the
   *                     sync could not bring yet: the note waits, also for a picture or side page of it
   *   synced            the vault belongs to an account that may hold archives; without it, a vault that ever synced
   *                     here is refused ('sync-history'), whatever the caller believes
   *   maxArchiveBytes   the sync server's limit for one file
   *   explicit          the user asked: also notes that were converted back
   * Returns `{ imported, conflicts, duplicates, renamed: [{ from, to }], reread: [archive], left: [{ path, reason }], more, removedPaths, backup }`, or `{ waiting }` when the
   * account is not ready or a conversion or an undo has to finish first. `removedPaths` has to be marked deleted for
   * the sync before its next cycle, also the ones in `error.partial` when it throws. No sync cycle may run meanwhile.
   */
  const run = async (root, options = {}) => {
    const prefixes = prefixesOf(options)
    if (cfg.accountReady && await cfg.accountReady(root) !== true) return { waiting: 'account-not-ready' }
    if (!options.synced && !cfg.accountReady && await cfg.vaultHasSyncHistory(root)) throw errorOf('sync-history', 'This vault has synced with an account.')
    if (vaultsInUse.has(root)) throw errorOf('busy', 'Die Umwandlung läuft bereits.')
    vaultsInUse.add(root)
    passes += 1
    const result = { imported: 0, conflicts: 0, duplicates: 0, renamed: [], reread: [], left: [], more: false, removedPaths: [], backup: null }
    try {
      const journal = await loadOldJournal(root)
      if (options.explicit === true && journal && giveUpUndo(journal, cfg.now())) await writeJsonAtomic(abs(root, JOURNAL_PATH), journal)
      if (oldRunOpen(journal)) return { waiting: 'conversion-open' }
      await cfg.beforeRun(root)
      const limit = options.limit > 0 ? options.limit : Infinity
      const ctx = {
        root, journal, explicit: options.explicit === true, listCopies: options.listCopies ?? {}, maxArchiveBytes: options.maxArchiveBytes || 0, loc: await locatorOf(root),
        prefixes, id: null, info: null, removed: result.removedPaths, archives: new Map(), names: new Set(), worksheets: new Map(), assets: new Map(), aliases: {}, settled: () => true, picturesUnknown: false, aliasesUnknown: false, listFailures: 0,
        // Stems of notes an interrupted run left half done and that cannot be finished now (`waitWith`).
        waiting: new Set(),
        // The logs of earlier runs as they were read first (`logOf`), and why handwriting without its note waits.
        logs: new Map(), inkWaits: null, logged: false,
        missing: prefixes.filter((value) => value.startsWith(`${INTERNAL}/`)),
      }
      const { folders, unknown } = await importFolders(root)
      // A folder of an earlier run that cannot be read may be one that was killed half way: a `.famd` it left may have lost
      // its note there. Notes without handwriting do not wait for it.
      let unsure = unknown !== null
      const settle = async (id, step) => {
        try { await step(); return true } catch (error) {
          if (!isDriveError(error)) throw error
          cfg.log('fanote import: the folder of an earlier run cannot be read now', { id, error: String(error.message || error) })
          unsure ||= worthWaiting(`${id} folder`, error)
          return false
        }
      }
      const dropped = new Set()
      // An original whose last delete failed (locked) is still set aside in a finished folder.
      for (const { id, info } of folders) if (info.finishedAt) await settle(id, async () => {
        if (!await exists(leavingDir(root, id))) return
        await settleLeaving(ctx, id)
        // It was kept for that file alone.
        if (info.notes !== 0 || await exists(leavingDir(root, id))) return
        dropped.add(id)
        await dropRecord(root, id)
      })
      const unfinished = folders.filter(({ info }) => !info.finishedAt && !belongsToOther(info))
      const usable = []
      const waitedBefore = ctx.waiting.size
      for (const folder of unfinished) {
        if (await settle(folder.id, async () => { await settleLeaving(ctx, folder.id); await finishRemovals(ctx, folder.id, prefixes) })) usable.push(folder)
      }
      const halfDone = ctx.waiting.size > waitedBefore
      if (usable.length) { ctx.id = usable[0].id; ctx.info = usable[0].info; ctx.resumed = true }
      const scan = withArriving(await scanVault(root, ctx.loc), cfg.arriving(root))
      const families = (await familiesOf(scan, ctx.loc, pdfConverted(root, ctx.loc, scan.archives))).filter((family) => !isExcluded(family, prefixes))
      const sidePages = await leftSidePages(root, scan, prefixes).catch(notNow('side pages'))
      families.push(...sidePages)
      ctx.scanned = new Set([...scan.files.keys(), ...[...scan.stories.values()].flat().map((file) => file.path)])
      ctx.scannedFolded = new Set([...ctx.scanned].map(fold))
      for (const relative of scan.archives) { ctx.archives.set(fold(relative), relative); ctx.names.add(relative) }
      if (families.length) {
        try {
          ctx.worksheets = indexById(await listDirFiles(root, `${INTERNAL}/worksheets`))
          ctx.assets = indexById(await listDirFiles(root, `${INTERNAL}/assets`))
        } catch (error) {
          if (!isDriveError(error)) throw error
          ctx.picturesUnknown = true // only the notes that show pictures wait
        }
        const aliases = await fsp.readFile(abs(root, ALIASES_PATH), 'utf8').then(JSON.parse).catch(unlessDrive(null)).catch(() => { ctx.aliasesUnknown = true; return null })
        if (aliases?.aliases && typeof aliases.aliases === 'object') ctx.aliases = aliases.aliases
      }
      const ink = families.filter((family) => !family.problem && !family.side && (family.famd || family.kind === 'famd'))
      const records = () => historyOf(root).catch((error) => { if (isFileError(error)) return { error }; throw error })
      const first = ink.length ? await records() : null
      ctx.settled = await secondLook(root, scan, sidePages)
      // Whose the handwriting is, is decided on what two looks agree on: the names beside it and what earlier runs wrote down.
      const sameNames = createSecondListing(scan, ctx.loc)
      for (const family of ink) {
        try { if (!await sameNames(family.dir, family.stem)) family.problem = 'changed' } catch (error) { family.problem = problemOf(error) }
      }
      if (first) {
        const second = await records()
        const stamp = ({ error, runs }) => error ? null : JSON.stringify([...runs])
        const failed = first.error ?? second.error
        const known = !failed && stamp(first) === stamp(second) && first.length === second.length
          && folders.map(({ id }) => id).filter((id) => !dropped.has(id)).sort().join() === [...second.runs.keys()].sort().join()
          && [...ctx.logs].every(([id, items]) => dropped.has(id) || JSON.stringify(second.runs.get(id)) === items)
        if (known) ctx.history = second
        else ctx.inkWaits = failed ? problemOf(failed) : 'changed'
      }
      const writable = new Map()
      const canWrite = async (family) => {
        const file = await ctx.loc.physical(family.main.path)
        const directory = family.kind === 'story' ? file : path.dirname(file)
        if (!writable.has(directory)) writable.set(directory, await writableDir(directory))
        return writable.get(directory)
      }
      const sizeOf = (family) => (family.kind === 'story' ? family.main.files.reduce((sum, file) => sum + file.size, 0) : family.main.size + (family.famd?.size ?? 0))
      const leave = (family, reason) => { if (reason !== 'nothing') result.left.push({ path: family.main.path, reason }) }
      /** Folders that stopped answering: their other notes are not tried one by one. */
      const down = new Set()
      const inUnreadable = (family) => down.has(family.dir) || [...scan.unreadable.keys()].some((folder) => family.main.path.startsWith(`${folder}/`))
      let listReadable = false
      /** Returns what `importLocked` returns; null for a note only the app writes. */
      const importOne = async (family) => {
        const left = (reason) => ({ outcome: 'left', reason })
        if (ctx.loc.offlineUnder(family.main.path)) return left('offline')
        if (family.problem) return left(family.problem)
        // One line for the name (docs/FANOTE_FORMAT.md 11.6), not one for each file.
        if (family.unclear) return left(family.kind !== 'famd' ? 'nothing' : famdProblem(await fsp.readFile(await ctx.loc.physical(family.main.path))) ?? 'same-name')
        if (ctx.inkWaits && family.kind === 'famd' && !family.side) return left(ctx.inkWaits)
        if (ctx.waiting.has(fold(`${family.dir}${family.stem}`)) || (unsure && (family.famd || family.kind === 'famd')) || inUnreadable(family)) return left('unreadable')
        // The drive takes nothing now: like a write that fails further on, and not a folder that is read-only.
        const can = await canWrite(family).catch((error) => { if (!isDriveError(error) || NO_SPACE.has(error.code)) throw error; return null })
        if (!can) return left(can === null ? 'failed' : 'read-only')
        const size = sizeOf(family)
        if (size > Math.min(ctx.maxArchiveBytes || Infinity, store.MAX_ARCHIVE_BYTES)) return left('too-large')
        // The archive, its temporary file never beside another one, and a copy of the originals where links do not work.
        const needed = Math.ceil(size * (1 + SPACE_RESERVE)) + 1024 * 1024
        const free = await cfg.freeBytes(root)
        if (free < needed) throw Object.assign(errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.'), { needed, free })
        const note = await noteOfCompanion(ctx, family)
        // A shared note is written by the app only.
        if (note?.name && (underPrefix(note.name, prefixes) || underPrefix(note.path, prefixes))) return null
        const locks = [family.main.path, ...(family.famd ? [family.famd.path] : []), ...(note?.path ? [note.path] : [])]
        for (const lock of locks) if (await cfg.isBusy(lock, lock === note?.path ? note.name : undefined)) return left('busy')
        // Also the handwriting that is not there yet: the first stroke on this note waits then, as for the conversion.
        if (['markdown', 'pdf'].includes(family.kind) && !family.famd) locks.push(`${family.dir}${family.stem}.famd`)
        if (!listReadable) { await withList(ctx, () => assertReadable(root)); listReadable = true }
        return cfg.withNoteLock(locks, () => importLocked(ctx, family, note))
      }
      /** The drive failed at a file of this note. It waits, the others go on; without the vault itself the pass ends. */
      const failedAt = async (family, error) => {
        if (error?.code === UNREADABLE) throw error
        if (NO_SPACE.has(error?.code)) throw errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.')
        const reason = problemOf(error)
        cfg.log('fanote import: a file cannot be read, the note waits', { path: family.main.path, error: String(error.message || error) })
        await fsp.readdir(root)
        await ctx.loc.physical(family.main.path).then((file) => fsp.readdir(path.dirname(file))).catch(() => down.add(family.dir))
        return { outcome: 'left', reason }
      }
      let handled = 0
      for (const family of families) {
        if (handled >= limit || !await cfg.isCurrentVault(root)) { result.more = true; break }
        const outcome = await importOne(family).catch((error) => failedAt(family, error))
        if (!outcome) continue
        if (outcome.outcome === 'left') leave(family, outcome.reason)
        else {
          handled += 1
          if (outcome.outcome === 'imported') result.imported += 1
          else result.duplicates += 1
          if (outcome.conflict) result.conflicts += 1
          if (outcome.renamed) result.renamed.push(outcome.renamed)
          if (outcome.reread) result.reread.push(outcome.reread)
        }
        await sleepTick()
      }
      if (ctx.id) {
        // With a note that is still half done, the folder stays open: the next run finishes what this one could not.
        if (!result.more && !halfDone) {
          await removeWorksheets(ctx)
          const items = await readLog(root, ctx.id)
          const written = ctx.logged || (ctx.logs.get(ctx.id) ?? '[]') !== '[]'
          // Written to, and not there now: the folder stays open, the next run reads it again.
          if (!items.length && written && !await exists(path.join(backupDir(root, ctx.id), IMPORT_LOG))) throw errorOf('EAGAIN', 'The log of this import cannot be read now')
          await tidyLeaving(root, ctx.id)
          // A file that could not be put back is still set aside: only with its record the next run brings it back.
          if (items.length || await exists(leavingDir(root, ctx.id))) {
            if (ownBackups(root)) await addToOldJournal(root, ctx.id, ctx.info, items)
            await writeJsonAtomic(path.join(backupDir(root, ctx.id), BACKUP_INFO), { ...ctx.info, notes: items.length, finishedAt: new Date(cfg.now()).toISOString() })
          } else await dropRecord(root, ctx.id)
        }
        if (await exists(backupDir(root, ctx.id))) result.backup = ownBackups(root) ? `${BACKUP_ROOT}/${ctx.id}` : backupDir(root, ctx.id)
      }
      if (!result.more) leftInk = new Set(result.left.filter((note) => note.reason === 'unclear').map((note) => note.path))
      if (result.imported || result.duplicates || result.left.length) await Promise.resolve(cfg.onImported(root, result)).catch(() => {})
      return result
    } catch (error) {
      // What went before the failure counts: its removed files still have to be marked deleted for the sync.
      throw Object.assign(error, { partial: result })
    } finally {
      vaultsInUse.delete(root)
    }
  }

  /** Of `paths`, the files the importer removed: a run killed before its delete marks leaves them "vanished" to the sync. */
  const removedByImport = async (root, paths) => {
    const asked = new Set((Array.isArray(paths) ? paths : []).filter((value) => typeof value === 'string'))
    if (!asked.size) return []
    const loc = await locatorOf(root)
    const found = new Set()
    // Not known is not removed: the sync keeps what this does not name. Without its folder nothing is known of a file: that
    // can be a share that is away. The folders of a story and those of side pages go with their last file.
    const folders = new Map()
    const isGone = async (relative, near) => {
      const file = await loc.physical(relative, near)
      if (await exists(file)) return false
      const names = file.split(path.sep)
      for (let at = names.length - (relative.split('/').length - lastingParts(relative)); at < names.length; at += 1) {
        const folder = names.slice(0, at).join(path.sep) || path.sep
        if (!folders.has(folder)) folders.set(folder, await fsp.readdir(folder).catch(() => null))
        if (!folders.get(folder)) return false
        if (!folders.get(folder).includes(names[at])) return true
      }
      return false
    }
    for (const { id } of (await importFolders(root)).folders) {
      for (const item of await readLog(root, id).catch(() => [])) {
        for (const relative of Object.keys(item.legacy)) {
          if (asked.has(relative) && !item.keep.includes(relative) && !loc.offlineUnder(relative) && await isGone(relative, item.target).catch(() => false)) found.add(relative)
        }
      }
    }
    return [...found]
  }

  /**
   * Whether the loose handwriting `famdPath` is not that of the typed note of this name, by the rule a run has for it: it
   * is unclear, or goes to a PDF or a note of another name. The app then neither shows nor writes it with the typed note
   * (fanote-foreign-ink.cjs). Reads only. Throws when a file it depends on cannot be read.
   */
  const foreignOnce = async (root, famdPath, last) => {
    const loc = await locatorOf(root)
    const { dir, stem } = splitStem(famdPath)
    const scan = await scanVault(root, loc, { folders: [dir.replace(/\/$/u, '')] })
    const ofName = (relative) => fold(splitStem(relative).stem) === fold(stem)
    for (const list of [scan.files, scan.stories]) for (const relative of [...list.keys()]) if (!ofName(relative)) list.delete(relative)
    const families = await familiesOf(scan, loc, pdfConverted(root, loc, scan.archives))
    const family = families.find((item) => item.main.path === famdPath || item.famd?.path === famdPath)
    if (!family) return false
    if (family.problem) throw errorOf(family.problem === 'changed' ? 'changed' : scan.unreadable.get(famdPath) ?? 'EIO', `Cannot read what belongs to ${famdPath}`)
    if (family.waits) return true
    const plain = archiveName(dir, stem)
    const ctx = { root, loc, names: scan.archives, archives: new Map([...scan.archives].map((name) => [fold(name), name])), prefixes: [] }
    // Beside a loose typed note the rule of 11.3 has decided.
    if (!ctx.archives.has(fold(plain)) || family.kind === 'markdown') return false
    const file = await loc.physical(ctx.names.has(plain) ? plain : ctx.archives.get(fold(plain)), famdPath)
    // The name is a PDF's by now, and without a loose text there is no typed note of it.
    const { kind } = await peekSure(file)
    if (kind !== 'markdown') return kind === 'pdf' && !families.some((item) => item.kind === 'markdown')
    // A PDF came with it, and nobody can say whose it is: beside a typed archive only what is certainly its own is shown.
    if (family.kind === 'pdf' || family.unclear) return !families.some((item) => item.kind === 'markdown')
    ctx.history = await historyOf(root)
    // Everything the answer comes from. The same as in the look before: large handwriting is not read and parsed again.
    const mayCount = new Set([...ctx.names].filter((name) => fold(name).startsWith(fold(`${dir}${stem}`))).concat(ctx.history.map(({ item }) => item.target).filter((name) => ctx.names.has(name))))
    const facts = [...ctx.names, null, JSON.stringify([ctx.history, [...scan.files], [...scan.stories]])]
    for (const name of [famdPath, ...mayCount]) {
      const info = await statIfThere(await loc.physical(name, famdPath))
      facts.push(name, info && [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join())
    }
    const seen = facts.join('\0')
    if (last.seen === seen) return last.foreign
    const note = await noteOfCompanion(ctx, family)
    last.foreign = note?.problem !== 'unreadable' && !(note?.name && fold(note.name) === fold(plain))
    last.seen = seen
    return last.foreign
  }

  /** "It is the note's" lets the app write into it: said only when two looks agree. One failed look is repeated. */
  const foreignCompanion = async (root, famdPath) => {
    const last = {}
    const look = () => foreignOnce(root, famdPath, last).catch((error) => { if (!MISSING.has(error?.code) && error?.code !== 'changed') throw error; return foreignOnce(root, famdPath, last) })
    return await look() || look()
  }

  return { foreignCompanion, leftInk: () => leftInk, pending, removedByImport, run }
}

// ── IPC ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const IMPORT_CHANNELS = Object.freeze({
  pending: 'fanotes:fanote-import-pending',
  run: 'fanotes:fanote-import-run',
  removed: 'fanotes:fanote-import-removed',
})

/** The id the sync knows a vault by (sync.cjs). */
const vaultIdOf = (root) => crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 32)

/** `host`: the one of `registerFanoteConversionIpc` (vaultRoot(), isEnabled() and the createImporter() options). */
function registerFanoteImportIpc({ handle, host }) {
  const importer = host.importer || createImporter(host)
  /** Every call names the vault it was decided for; the paths in it mean something else in another one. */
  const answer = (operation, vaultOf = (argument) => argument?.vault) => async (_event, ...values) => {
    try {
      if (!host.isEnabled()) return { waiting: 'disabled' }
      const root = await host.vaultRoot()
      if (vaultOf(...values) !== vaultIdOf(root)) return { waiting: 'other-vault' }
      return await operation(root, values[0])
    } catch (error) {
      return { error: { code: error?.code || 'failed', message: String(error?.message || error), needed: error?.needed, free: error?.free }, ...(error?.partial ? { partial: error.partial } : {}) }
    }
  }
  const optionsOf = (value) => ({
    exclude: Array.isArray(value?.exclude) && value.exclude.every((item) => typeof item === 'string') ? value.exclude : null,
    synced: value?.synced === true,
    explicit: value?.explicit === true,
    listCopies: listCopiesOf(value),
    maxArchiveBytes: Number(value?.maxArchiveBytes) > 0 ? Math.floor(Number(value.maxArchiveBytes)) : 0,
    limit: Math.max(1, Math.min(200, Math.floor(Number(value?.limit)) || 50)),
  })
  handle(IMPORT_CHANNELS.pending, answer((root, options) => importer.pending(root, optionsOf(options))))
  handle(IMPORT_CHANNELS.run, answer((root, options) => importer.run(root, optionsOf(options))))
  handle(IMPORT_CHANNELS.removed, answer(async (root, paths) => ({ paths: await importer.removedByImport(root, paths) }), (_paths, vault) => vault))
  return importer
}

module.exports = {
  listCopiesOf,
  ALIASES_PATH,
  BACKUP_INFO,
  BACKUP_ROOT,
  IMPORT_CHANNELS,
  INTERNAL,
  JOURNAL_PATH,
  LABELS,
  LINK_FALLBACK,
  MAIN_EXTENSIONS,
  SHARED_INBOX,
  abs,
  arrivedFile,
  UNCLEAR,
  companionOwnerOf,
  withArriving,
  createImporter,
  createLocator,
  archivesNamed,
  claimsInk,
  createSecondListing,
  hasTypedText,
  textArchiveOf,
  errorOf,
  exists,
  importDetails,
  famdMirrorsMarkdown,
  famdProblem,
  fold,
  giveUpUndo,
  hashFileStreaming,
  idOfFile,
  ifDamaged,
  importCandidateFolders,
  indexById,
  insideDir,
  isDriveError,
  isFileError,
  folderIdOf,
  waitsForPdf,
  missingWhat,
  listDirFiles,
  newFileOfIds,
  markerIds,
  moveExclusive,
  newMigrationId,
  normalizePrefixes,
  pdfProblem,
  pdfProblemOf,
  pruneEmptyDirs,
  readJson,
  registerFanoteImportIpc,
  scanImportCandidates,
  sameEntry,
  scanVault,
  sha256,
  sidePagesOf,
  sleepTick,
  splitStem,
  statOf,
  statIfThere,
  storyFiles,
  temporaryBeside,
  underPrefix,
  unlessDrive,
  unlessMissing,
  vaultsInUse,
  worksheetsOfFamd,
  writableDir,
  writeJsonAtomic,
}
