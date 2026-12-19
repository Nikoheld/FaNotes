'use strict'

// Conversion of a vault to .fanote and back (docs/FANOTE_FORMAT.md section 11). Plain Node, no Electron: everything
// the app has to provide (preview rendering, note locks, busy notes, sync between batches, free space) is injected.
//
// Safety rules (owner, absolute): never lose a note or ink. Every legacy file is backed up (hard link, else copy)
// before anything is removed; a legacy file is removed only after the archive was written, read back from disk and
// every entry compared with the SHA-256 of the legacy file; the journal (`.fanotes/fanote-migration.json`) makes the
// run resumable after a kill at any point, and an existing archive whose entries equal the legacy bytes is accepted
// as written, so a re-run changes nothing.
//
// Files (all local, never synced, except the alias map):
//   .fanotes/fanote-migration.json        journal (this device only)
//   .fanotes/fanote-aliases.json          { v: 1, aliases } renamed collisions (synced)
//   .fanotes/legacy-backup/<id>/<path>    every legacy file that was removed or moved into an archive

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const store = require('./fanote-store.cjs')
const layout = require('./fanote-layout.cjs')

const { core } = store
const INTERNAL = '.fanotes'
const JOURNAL_PATH = `${INTERNAL}/fanote-migration.json`
const ALIASES_PATH = `${INTERNAL}/fanote-aliases.json`
const BACKUP_ROOT = `${INTERNAL}/legacy-backup`
const BACKUP_INFO = '.backup-info.json'
/** Archives the beta.5 repair set aside (local, never synced, never restored or deleted automatically). */
const LEFTOVERS_ROOT = `${INTERNAL}/linked-leftovers`
const BATCH_SIZE = 50
const PREVIEW_BUDGET_MS = 30_000
const BACKUP_OFFER_DELETE_DAYS = 90
const SPACE_FACTOR = 1.2
const FINAL_STATES = new Set(['removed', 'reverted', 'superseded', 'excluded'])
const OPEN_STATES = new Set(['planned', 'written', 'verified'])
/** Tries per note (within one run and across runs) before it stays in the legacy format until "Erneut prüfen". */
const MAX_ATTEMPTS = 3
/** Received shares. Shares stay in the legacy format in v1 (docs/FANOTE_FORMAT.md 9): never converted. */
const SHARED_INBOX = 'Mit mir geteilt'

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const sleepTick = () => new Promise((resolve) => { setImmediate(resolve) })
const abs = (root, relative) => path.join(root, ...relative.split('/'))
const fold = (value) => value.normalize('NFC').toLowerCase()
const errorOf = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra)
const exists = (target) => fsp.lstat(target).then(() => true, () => false)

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
const skippedName = (name) => name.startsWith('.') || name.startsWith('~$') || /\.(?:tmp|part|crdownload|lock)$/iu.test(name) || name.endsWith('~')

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

const writeJsonAtomic = async (target, value) => {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  const handle = await fsp.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(value))
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await fsp.rename(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

const readJson = async (target) => {
  let text
  try { text = await fsp.readFile(target, 'utf8') } catch (error) { if (error?.code === 'ENOENT') return null; throw error }
  try { return JSON.parse(text) } catch {
    // A damaged journal must not block the vault: keep it aside and plan again (existing archives are re-adopted).
    await fsp.rename(target, `${target}.damaged-${Date.now()}`).catch(() => {})
    return null
  }
}

// ── Scan ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const statOf = (info) => ({ size: info.size, mtimeMs: Math.floor(info.mtimeMs), birthtimeMs: Math.floor(info.birthtimeMs || 0) })

/** `.fanotes-<pid>.<hex>.tmp` (store.writeFanoteFile): left behind by a killed writer. */
const STALE_TEMP = /^\.fanotes-(\d+)\.[0-9a-f]{20}\.tmp$/u
const sweepStaleTemp = async (target, name) => {
  const pid = Number(STALE_TEMP.exec(name)[1])
  let alive = pid === process.pid
  if (!alive) {
    try { process.kill(pid, 0); alive = true } catch (error) { alive = error?.code === 'EPERM' }
  }
  const info = await fsp.lstat(target).catch(() => null)
  if (info && (!alive || Date.now() - info.mtimeMs > 3_600_000)) await fsp.rm(target, { force: true }).catch(() => {})
}

/** Every file of the `.story` folder `relative` at `absolute`, in a stable order. */
const storyFiles = async (absolute, relative) => {
  const list = []
  const walk = async (absDir, relDir, prefix) => {
    let entries
    try { entries = await fsp.readdir(absDir, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (/\.tmp$/iu.test(entry.name) || entry.name.startsWith('~$')) continue
      const child = `${relDir}/${entry.name}`
      if (entry.isDirectory()) await walk(path.join(absDir, entry.name), child, `${prefix}${entry.name}/`)
      else if (entry.isFile()) {
        const info = await fsp.lstat(path.join(absDir, entry.name)).catch(() => null)
        if (info?.isFile()) list.push({ path: child, entry: `${prefix}${entry.name}`, ...statOf(info) })
      }
    }
  }
  await walk(absolute, relative, '')
  return list
}

/**
 * Walks the vault as the tree and sync see it: note files by logical path, story folders with all their files,
 * existing archives. A linked folder is read from its locations (the vault-root folder of that name is hidden and
 * skipped); an offline one is skipped whole. `locator` defaults to a vault without linked folders.
 */
const scanVault = async (root, locator = null) => {
  const loc = locator || await createLocator(root, {})
  const files = new Map()
  const stories = new Map()
  const archives = new Set()
  /** Notes found in two locations of one linked folder: the first location wins, as in the tree. */
  const duplicates = []
  const walkDir = async (relDir, directories) => {
    if (relDir && loc.offlineUnder(relDir)) return
    const sources = (relDir && loc.exact(relDir)) || directories
    const subdirs = new Map()
    for (const directory of sources) {
      let entries
      try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch { continue }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const entry of entries) {
        const relative = relDir ? `${relDir}/${entry.name}` : entry.name
        const absolute = path.join(directory, entry.name)
        if (entry.isFile() && STALE_TEMP.test(entry.name)) { await sweepStaleTemp(absolute, entry.name); continue }
        if (skippedName(entry.name)) continue
        if (entry.isDirectory()) {
          if (/\.story$/iu.test(entry.name) && entry.name.length > '.story'.length) {
            // The first location that has it, as in the tree.
            if (stories.has(relative) || files.has(relative)) { duplicates.push(relative); continue }
            stories.set(relative, await storyFiles(absolute, relative))
          } else {
            if (!subdirs.has(entry.name)) subdirs.set(entry.name, [])
            subdirs.get(entry.name).push(absolute)
          }
        } else if (entry.isFile()) {
          if (files.has(relative) || archives.has(relative)) { duplicates.push(relative); continue }
          if (layout.isFanotePath(relative)) { archives.add(relative); continue }
          const lower = entry.name.toLowerCase()
          if (!/\.(?:md|markdown|famd|pdf)$/u.test(lower)) continue
          const info = await fsp.lstat(absolute).catch(() => null)
          if (info?.isFile()) files.set(relative, statOf(info))
        }
      }
    }
    for (const [name, list] of subdirs) await walkDir(relDir ? `${relDir}/${name}` : name, list)
  }
  await walkDir('', [root])
  return { files, stories, archives, duplicates }
}

const listDirFiles = async (root, relDir) => {
  let entries
  try { entries = await fsp.readdir(abs(root, relDir), { withFileTypes: true }) } catch { return [] }
  const result = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || /\.tmp$/iu.test(entry.name)) continue
    const info = await fsp.lstat(abs(root, `${relDir}/${entry.name}`)).catch(() => null)
    if (info?.isFile()) result.push({ name: entry.name, path: `${relDir}/${entry.name}`, ...statOf(info) })
  }
  return result.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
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
    const { parseFamd } = require('./famd.cjs')
    const body = String(parseFamd(famdText).markdown || '').replace(/\r\n/gu, '\n').trim()
    return body.length > 0 && body === String(markdownText).replace(/\r\n/gu, '\n').trim()
  } catch {
    return false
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

const MAIN_EXTENSIONS = ['.md', '.markdown', '.pdf']

/** Which of the notes of one name (`mains`: Markdown first, the PDF last) the `.famd` belongs to; -1 without any. */
const companionOwnerOf = async (loc, mains, famdPath) => {
  const markdown = mains.findIndex((main) => !/\.pdf$/iu.test(main))
  if (mains.length > 1 && markdown >= 0) {
    const famdText = await fsp.readFile(await loc.physical(famdPath), 'utf8').catch(() => '')
    const markdownText = await fsp.readFile(await loc.physical(mains[markdown]), 'utf8').catch(() => '')
    if (famdMirrorsMarkdown(famdText, markdownText)) return markdown
  }
  return mains.length - 1
}

/** Where the blank side pages of a PDF note may be. */
const sidePagesOf = (main) => {
  const { dir, name } = layout.splitPath(main)
  return [...new Set([`${layout.PDF_SIDE_PREFIX}${main}.famd`, `${layout.PDF_SIDE_PREFIX}${dir}${name.slice(0, name.lastIndexOf('.'))}.pdf.famd`])]
}

/**
 * The families of the vault (11.3 step 2), without hashes or targets yet. `claimed` = legacy paths that already
 * belong to a journal item and are not planned again.
 */
const findFamilies = async (root, scan, claimed, loc) => {
  const groups = new Map()
  const group = (dir, stem) => {
    const key = `${dir}\0${stem}`
    if (!groups.has(key)) groups.set(key, { dir, stem, markdown: [], pdf: null, famd: null, story: null })
    return groups.get(key)
  }
  for (const [relative, info] of scan.files) {
    if (claimed.has(relative)) continue
    const { dir, stem, extension } = splitStem(relative)
    const lower = extension.toLowerCase()
    const entry = { path: relative, ...info }
    if (lower === '.md' || lower === '.markdown') group(dir, stem).markdown.push({ ...entry, extension })
    else if (lower === '.pdf') group(dir, stem).pdf = entry
    else if (lower === '.famd') group(dir, stem).famd = entry
  }
  for (const [relative, list] of scan.stories) {
    if (list.some((file) => claimed.has(file.path))) continue
    const { dir, name } = layout.splitPath(relative)
    const stem = name.slice(0, name.lastIndexOf('.'))
    group(dir, stem).story = { path: relative, files: list }
  }
  const notes = []
  const skipped = []
  for (const key of [...groups.keys()].sort()) {
    const g = groups.get(key)
    g.markdown.sort((a, b) => (a.extension === '.md' ? -1 : b.extension === '.md' ? 1 : a.extension < b.extension ? -1 : 1))
    const mains = [...g.markdown.map((file) => ({ kind: 'markdown', file })), ...(g.pdf ? [{ kind: 'pdf', file: g.pdf }] : [])]
    const companionOwner = g.famd ? await companionOwnerOf(loc, mains.map((main) => main.file.path), g.famd.path) : -1
    const ordered = mains.map((main, index) => ({ main, companion: index === companionOwner }))
    ordered.sort((a, b) => Number(b.companion) - Number(a.companion))
    // Claimed files of the same name: a `.famd` of theirs is no page of its own, and a PDF or text that arrived after
    // its `.famd` is no note without it. The item that claims them takes the new file in (see `arrivedSince`).
    const claimedHere = (extension) => claimed.has(`${g.dir}${g.stem}${extension}`)
    for (const { main, companion } of ordered) {
      const joins = !g.famd && claimedHere('.famd') && !MAIN_EXTENSIONS.some(claimedHere)
      notes.push({ dir: g.dir, stem: g.stem, kind: main.kind, main: main.file, famd: companion ? g.famd : null, joins })
    }
    if (g.story) notes.push({ dir: g.dir, stem: g.stem, kind: 'story', main: g.story, famd: null })
    if (g.famd && mains.length === 0) notes.push({ dir: g.dir, stem: g.stem, kind: 'famd', main: g.famd, famd: null, joins: MAIN_EXTENSIONS.some(claimedHere) })
  }
  return { notes, skipped }
}

/** Builds the journal item of a family: reads and hashes every legacy file once. */
const buildItem = async (root, note, indexes, migrationId, loc) => {
  const legacy = {}
  const sizes = {}
  const entries = {}
  const keep = []
  const times = { births: [], mtimes: [] }
  const addFile = async (relative, entry, info, { keepCopy = false } = {}) => {
    const problem = core.entryNameProblem(entry)
    if (problem) throw errorOf('bad-entry-name', `${relative}: ${problem}`)
    legacy[relative] = await hashFileStreaming(await loc.physical(relative))
    sizes[relative] = info?.size ?? 0
    entries[entry] = relative
    if (keepCopy) keep.push(relative)
    else {
      if (info.birthtimeMs > 0) times.births.push(info.birthtimeMs)
      times.mtimes.push(info.mtimeMs)
    }
  }
  let legacyExtension
  let markerText = ''
  let famdTexts = []
  const { dir, stem } = note
  if (note.kind === 'story') {
    for (const file of note.main.files) await addFile(file.path, file.entry, file)
    if (!entries[core.ENTRY_STORY_JSON]) throw errorOf('no-story-json', `${note.main.path}: story.json is missing`)
  } else {
    if (note.kind === 'markdown') {
      await addFile(note.main.path, layout.ENTRY.noteMd, note.main)
      if (note.main.extension !== '.md') legacyExtension = note.main.extension
      markerText += await fsp.readFile(await loc.physical(note.main.path), 'utf8')
    } else if (note.kind === 'pdf') {
      await addFile(note.main.path, layout.ENTRY.documentPdf, note.main)
      for (const side of sidePagesOf(note.main.path)) {
        const info = await fsp.lstat(abs(root, side)).catch(() => null)
        if (info?.isFile()) { await addFile(side, layout.ENTRY.sidePages, statOf(info)); break }
      }
    }
    const famd = note.kind === 'famd' ? note.main : note.famd
    if (famd) {
      await addFile(famd.path, layout.ENTRY.noteFamd, famd)
      const text = await fsp.readFile(await loc.physical(famd.path), 'utf8')
      famdTexts.push(text)
      markerText += `\n${text}`
    }
    const ids = markerIds(markerText, famdTexts.flatMap(worksheetsOfFamd))
    for (const id of ids.worksheets) {
      for (const file of indexes.worksheets.get(id) || []) await addFile(file.path, `${layout.ENTRY.pictures}${file.name}`, file)
    }
    for (const id of ids.ink) {
      for (const file of indexes.assets.get(id) || []) await addFile(file.path, `${layout.ENTRY.assets}${file.name}`, file, { keepCopy: true })
    }
  }
  const all = [...times.births, ...times.mtimes]
  const mtimes = times.mtimes.length ? times.mtimes : [0]
  return {
    migrationId,
    kind: note.kind,
    mainPath: note.main.path,
    desired: layout.archivePathForStem(dir, stem),
    target: layout.archivePathForStem(dir, stem),
    naming: 'numbered',
    legacy,
    sizes,
    entries,
    keep,
    legacyExtension,
    created: new Date(all.length ? Math.min(...all) : 0).toISOString(),
    modified: new Date(Math.max(...mtimes)).toISOString(),
    state: 'planned',
  }
}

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
  await fsp.mkdir(path.dirname(destination), { recursive: true })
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
    const handle = await fsp.open(temporary, 'r+')
    try { await handle.sync() } finally { await handle.close() }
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

/** True when a file can be created in `directory` (a probe file, created and removed; Windows ignores folder modes). */
const writableDir = async (directory) => {
  const probe = temporaryBeside(path.join(directory, 'x'))
  try {
    const handle = await fsp.open(probe, 'wx', 0o600)
    await handle.close()
    await fsp.rm(probe, { force: true })
    return true
  } catch {
    return false
  }
}

// ── Converter ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `config`:
 *   appVersion, deviceName, now() -> ms
 *   renderPreview(family) -> Promise<Uint8Array|null>   (null / failure / budget -> placeholder, marked stale)
 *   withNoteLock(paths, op), isBusy(path)               (an open or dirty note is skipped and retried)
 *   onBatch({ done, total }), shouldStop()              (sync + lease heartbeat between batches)
 *   freeBytes(root) -> Promise<number>, log(message, data)
 *   folderLocations(root) -> { logicalFolder: [absolute locations] }   the vault's linked folders (may throw: the
 *     links could not be read, and nothing is converted rather than the hidden vault-root folders)
 *   previewBudgetMs, batchSize, journalEvery
 */
const createConverter = (config = {}) => {
  const cfg = {
    appVersion: config.appVersion || '0.0.0',
    deviceName: config.deviceName || 'Gerät',
    now: config.now || (() => Date.now()),
    renderPreview: config.renderPreview || null,
    withNoteLock: config.withNoteLock || (async (_paths, operation) => operation()),
    isBusy: config.isBusy || (async () => false),
    onBatch: config.onBatch || (async () => {}),
    shouldStop: config.shouldStop || (() => false),
    freeBytes: config.freeBytes || (async (root) => {
      const info = await fsp.statfs(root)
      return Number(info.bavail) * Number(info.bsize)
    }),
    log: config.log || (() => {}),
    onLinkedRepair: config.onLinkedRepair || null,
    knownSyncPaths: config.knownSyncPaths || null,
    previewBudgetMs: config.previewBudgetMs ?? PREVIEW_BUDGET_MS,
    batchSize: config.batchSize || BATCH_SIZE,
    journalEvery: config.journalEvery || 20,
    folderLocations: config.folderLocations || (() => ({})),
  }
  // The linked folders of a vault, read again at most every 2 s (a link changed in the app counts at once enough).
  const locators = new Map()
  const locatorFor = async (root) => {
    const cached = locators.get(root)
    if (cached && cfg.now() - cached.at < 2_000) return cached.locator
    const locator = await createLocator(root, await cfg.folderLocations(root))
    locators.set(root, { at: cfg.now(), locator })
    return locator
  }
  /** Whether the folder of a note in a linked folder can be written (cached with the locator); always true elsewhere. */
  const writable = new Map()
  const writableFor = async (root, relative) => {
    const loc = await locatorFor(root)
    if (!loc.isLinked(relative)) return true
    const directory = path.dirname(await loc.physical(relative))
    const cached = writable.get(directory)
    if (cached && cfg.now() - cached.at < 2_000) return cached.ok
    const ok = await writableDir(directory)
    writable.set(directory, { at: cfg.now(), ok })
    return ok
  }
  /** The file on disk of a logical vault path (`near`: a sibling that decides the location of a new file). */
  const at = async (root, relative, near = null) => (await locatorFor(root)).physical(relative, near)
  const running = new Set()
  /** Vault paths this converter removed in the current call (legacy files, or archives moved into the backup): the
   * renderer marks them deleted for sync before the next cycle (otherwise sync takes them for vanished). */
  let removedNow = new Set()

  // Journal ----------------------------------------------------------------------------------------------------------

  class Journal {
    constructor(root, data) {
      this.root = root
      this.data = data
      this.dirty = 0
      this.queue = Promise.resolve()
    }

    get items() { return this.data.items }
    get migration() { return this.data.migrations[this.data.id] }
    touch() { this.dirty += 1 }
    flush() {
      this.dirty = 0
      const snapshot = JSON.stringify(this.data)
      this.queue = this.queue.then(() => writeJsonAtomic(abs(this.root, JOURNAL_PATH), JSON.parse(snapshot)))
      return this.queue
    }

    async maybeFlush(every) { if (this.dirty >= every) await this.flush() }
  }

  const loadJournal = async (root) => {
    const data = await readJson(abs(root, JOURNAL_PATH))
    if (!data || data.v !== 1 || !Array.isArray(data.items) || !data.migrations || !data.migrations[data.id]) return null
    return new Journal(root, data)
  }

  const migrationOpen = (journal) => Boolean(journal) && !journal.migration.finishedAt && !journal.migration.revertedAt

  // Aliases ----------------------------------------------------------------------------------------------------------

  const readAliases = async (root) => {
    const data = await readJson(abs(root, ALIASES_PATH))
    return data && data.v === 1 && data.aliases && typeof data.aliases === 'object' ? data : { v: 1, aliases: {} }
  }

  const setAlias = async (root, from, to) => {
    const data = await readAliases(root)
    if (to === null) delete data.aliases[from]
    else if (data.aliases[from] === to) return
    else data.aliases[from] = to
    const sorted = Object.fromEntries(Object.entries(data.aliases).sort(([a], [b]) => (a < b ? -1 : 1)))
    await writeJsonAtomic(abs(root, ALIASES_PATH), { v: 1, aliases: sorted })
  }

  // Backup -----------------------------------------------------------------------------------------------------------

  const backupDirOf = (root, id) => abs(root, `${BACKUP_ROOT}/${id}`)

  /**
   * The backup file of one legacy file of an item: `legacy-backup/<run>/[<backupSub>/]<path>`, or the name recorded in
   * `item.backupNames` when that path was taken by other content (the same path backed up twice in one run: a note
   * recreated during the run, or the hidden twin beta.5 backed up under the path of a linked note).
   */
  const backupPathOf = (root, item, relative) => {
    const base = item.backupSub ? path.join(backupDirOf(root, item.migrationId), item.backupSub) : backupDirOf(root, item.migrationId)
    const name = item.backupNames?.[relative] ?? relative
    return path.join(base, ...name.split('/'))
  }

  /**
   * Hard link where the file system allows it, else a verified copy. Never overwrites an existing backup file, and
   * never takes one with other content for this file's backup: the file then gets its own name, recorded in
   * `item.backupNames` (the caller writes the journal before any legacy file goes). Returns 'present', 'link', 'copy',
   * or 'renamed-link' / 'renamed-copy' when it got its own name.
   */
  const backupFile = async (root, item, relative, expectedSha) => {
    const source = await at(root, relative, item.mainPath)
    let renamed = false
    let destination = backupPathOf(root, item, relative)
    for (let number = 2; await exists(destination); number += 1) {
      if (!expectedSha || await hashFileStreaming(destination) === expectedSha) return 'present'
      if (number > 1000) throw errorOf('backup-name', `No free backup name for ${relative}`)
      item.backupNames = { ...(item.backupNames || {}), [relative]: `.alt-${number}/${relative}` }
      destination = backupPathOf(root, item, relative)
      renamed = true
    }
    const kind = (how) => (renamed ? `renamed-${how}` : how)
    await fsp.mkdir(path.dirname(destination), { recursive: true })
    try {
      await fsp.link(source, destination)
      return kind('link')
    } catch (error) {
      if (error?.code === 'EEXIST') return backupFile(root, item, relative, expectedSha)
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK', 'ENOSYS', 'EACCES'].includes(error?.code)) throw error
    }
    const temporary = `${destination}.${process.pid}.tmp`
    try {
      await fsp.copyFile(source, temporary, fs.constants.COPYFILE_EXCL)
      if (expectedSha && await hashFileStreaming(temporary) !== expectedSha) throw errorOf('backup-mismatch', `Backup of ${relative} does not match`)
      const info = await fsp.stat(source)
      await fsp.utimes(temporary, info.atime, info.mtime).catch(() => {})
      await fsp.link(temporary, destination)
    } catch (error) {
      if (error?.code === 'EEXIST') return backupFile(root, item, relative, expectedSha)
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EMLINK', 'EACCES'].includes(error?.code)) throw error
      // No hard links on the vault's drive: the name was free a moment ago.
      if (await exists(destination)) return backupFile(root, item, relative, expectedSha)
      await fsp.rename(temporary, destination)
    } finally {
      await fsp.rm(temporary, { force: true }).catch(() => {})
    }
    return kind('copy')
  }

  const writeBackupInfo = async (root, id, patch) => {
    const file = path.join(backupDirOf(root, id), BACKUP_INFO)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    const previous = await readJson(file) || {}
    await writeJsonAtomic(file, { ...previous, id, ...patch })
  }

  // Plan -------------------------------------------------------------------------------------------------------------

  /**
   * `options`: `exclude` (shared roots; `Mit mir geteilt` always), `maxArchiveBytes` (the sync server's per-file
   * limit: a bigger note stays legacy), `explicit` (the user asked: notes that failed before or were converted back
   * are planned again; an automatic run leaves them alone).
   */
  const planItems = async (root, journal, migrationId, naming, claimed, options = {}) => {
    const loc = await locatorFor(root)
    const scan = await scanVault(root, loc)
    if (scan.duplicates.length) cfg.log('fanote conversion: a name exists in two locations of a linked folder; the first location is used', { paths: scan.duplicates.slice(0, 50) })
    const exclude = normalizePrefixes(options.exclude)
    const { notes: found } = await findFamilies(root, scan, claimed, loc)
    const skipped = []
    const notes = []
    for (const note of found) {
      if (note.joins) continue
      if (underPrefix(note.main.path, exclude) || (note.famd && underPrefix(note.famd.path, exclude))) continue
      // A linked folder FaNotes cannot write to (a read-only share or drive) is left as it is, before any backup.
      if (!await writableFor(root, note.main.path)) { skipped.push({ path: note.main.path, reason: 'read-only' }); continue }
      notes.push(note)
    }
    if (skipped.length) cfg.log('fanote conversion: notes in a read-only linked folder stay in the old format', { paths: skipped.map((item) => item.path).slice(0, 50) })
    const worksheets = indexById(await listDirFiles(root, `${INTERNAL}/worksheets`))
    const assets = indexById(await listDirFiles(root, `${INTERNAL}/assets`))
    // Names that exist on disk are decided when the note is written (equal content is re-adopted), not here.
    const taken = new Set()
    for (const item of journal ? journal.items : []) if (item.state !== 'reverted') taken.add(fold(item.target))
    const items = []
    for (const note of notes) {
      let item
      try {
        item = await buildItem(root, note, { worksheets, assets }, migrationId, loc)
      } catch (error) {
        skipped.push({ path: note.main.path, reason: String(error?.message || error) })
        continue
      }
      item.naming = naming
      // Planned through the folder links (2026.12.1-beta.6 on): beta.5 items lack it (the repair tells them apart).
      if (config.folderLocations) item.located = true
      const bytes = Object.keys(item.legacy).reduce((sum, relative) => sum + (item.sizes?.[relative] ?? 0), 0)
      if (options.maxArchiveBytes && bytes > options.maxArchiveBytes) {
        skipped.push({ path: note.main.path, reason: 'too-large', bytes })
        continue
      }
      // Converted back or given up before, unchanged since: only the user's own request plans it again.
      const sameAs = (other) => other.mainPath === item.mainPath && Object.keys(item.legacy).length === Object.keys(other.legacy).length && Object.entries(item.legacy).every(([relative, hash]) => other.legacy[relative] === hash)
      if (!options.explicit && journal && journal.items.some((other) => (other.state === 'reverted' || (other.state === 'failed' && (other.attempts || 0) >= MAX_ATTEMPTS)) && sameAs(other))) {
        skipped.push({ path: note.main.path, reason: 'held' })
        continue
      }
      // Two families of one stem (X.md and X.pdf): the first keeps X.fanote, the others get a numbered name now.
      // A name that exists on disk is decided at write time (equal content is accepted, anything else is renamed).
      const planned = items.some((other) => fold(other.target) === fold(item.target))
      if (planned) {
        item.target = freeNumberedName(item.desired, taken, items)
        item.alias = true
      }
      items.push(item)
    }
    return { items, skipped }
  }

  const freeNumberedName = (desired, taken, planned) => {
    const base = desired.slice(0, -layout.FANOTE_EXTENSION.length)
    const used = new Set([...taken, ...planned.map((item) => fold(item.target))])
    for (let number = 2; number < 10_000; number += 1) {
      const candidate = `${base} (${number})${layout.FANOTE_EXTENSION}`
      if (!used.has(fold(candidate))) return candidate
    }
    throw errorOf('no-free-name', `No free name for ${desired}`)
  }

  const conflictName = (desired, at) => {
    const { dir, name } = layout.splitPath(desired)
    const stem = name.slice(0, -layout.FANOTE_EXTENSION.length)
    const pad = (value) => String(value).padStart(2, '0')
    const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}`
    const device = cfg.deviceName.replace(/[\\/:*?"<>|\0-\x1f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40) || 'Gerät'
    const suffix = ` (Konflikt ${device} ${stamp})${layout.FANOTE_EXTENSION}`
    let shortened = stem
    while (Buffer.byteLength(shortened + suffix) > 255 && shortened.length > 1) shortened = shortened.slice(0, -1)
    return `${dir}${shortened}${suffix}`
  }

  const checkSpace = async (root, items, hardLinks) => {
    let bytes = 0
    // Files in a linked folder on another drive are copied into the backup, never hard-linked.
    let copied = 0
    for (const item of items) {
      for (const relative of Object.keys(item.legacy)) {
        const physical = await at(root, relative)
        const info = await fsp.lstat(physical).catch(() => null)
        if (info) {
          bytes += info.size
          if (!insideDir(root, physical)) copied += info.size
        }
      }
    }
    const needed = Math.ceil(bytes * (SPACE_FACTOR + (hardLinks ? 0 : 1)) + (hardLinks ? copied : 0))
    const free = await cfg.freeBytes(root)
    if (free < needed) throw errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.', { needed, free })
    return { needed, free, bytes }
  }

  const hardLinksWork = async (root) => {
    const dir = abs(root, `${BACKUP_ROOT}`)
    await fsp.mkdir(dir, { recursive: true })
    const probe = path.join(dir, `.probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}`)
    try {
      await fsp.writeFile(probe, 'x')
      await fsp.link(probe, `${probe}.l`)
      return true
    } catch {
      return false
    } finally {
      await fsp.rm(probe, { force: true }).catch(() => {})
      await fsp.rm(`${probe}.l`, { force: true }).catch(() => {})
    }
  }

  /**
   * Opens the journal for a run: resumes an unfinished migration, or plans a new one when legacy notes exist.
   * `stragglers` forces the Konflikt naming for notes whose archive already exists (11.4).
   */
  const prepare = async (root, { stragglers = false, exclude = [], maxArchiveBytes = 0, explicit = false } = {}) => {
    const journal = await loadJournal(root)
    if (migrationOpen(journal)) {
      const prefixes = normalizePrefixes(exclude)
      for (const item of journal.items) {
        if (item.migrationId !== journal.data.id) continue
        // A note under a share created since the plan stays legacy (nothing was written for it yet).
        if (item.state === 'planned' && underPrefix(item.mainPath, prefixes)) { item.state = 'excluded'; continue }
        // A note that failed is tried again by the next run, up to MAX_ATTEMPTS; `explicit` (Erneut prüfen) starts over.
        if (item.state === 'failed' && (explicit || (item.attempts || 0) < MAX_ATTEMPTS)) {
          if (explicit) item.attempts = 0
          item.state = item.failedAt === 'verified' ? 'verified' : 'planned'
        }
      }
      return { journal, resumed: true, skipped: [], created: false }
    }
    const afterFinished = Boolean(journal) && !journal.migration.revertedAt
    const naming = stragglers || afterFinished ? 'konflikt' : 'numbered'
    const migrationId = newMigrationId()
    const { items, skipped } = await planItems(root, journal, migrationId, naming, new Set(), { exclude, maxArchiveBytes, explicit })
    if (!items.length) return { journal, resumed: false, skipped, created: false, empty: true }
    const hardLinks = await hardLinksWork(root)
    await checkSpace(root, items, hardLinks)
    // A note planned again replaces its earlier failed item, which must no longer hold its legacy files.
    const planned = new Set(items.map((item) => item.mainPath))
    for (const old of journal ? journal.items : []) if (old.state === 'failed' && planned.has(old.mainPath)) old.state = 'superseded'
    const data = journal ? journal.data : { v: 1, id: migrationId, startedAt: new Date(cfg.now()).toISOString(), device: cfg.deviceName, migrations: {}, items: [] }
    data.id = migrationId
    data.device = cfg.deviceName
    data.migrations[migrationId] = {
      startedAt: new Date(cfg.now()).toISOString(), mode: naming === 'konflikt' ? 'straggler' : 'initial', device: cfg.deviceName, appVersion: cfg.appVersion, notes: items.length,
    }
    data.startedAt = data.migrations[migrationId].startedAt
    data.items.push(...items)
    const fresh = journal || new Journal(root, data)
    await fresh.flush()
    await writeBackupInfo(root, migrationId, { createdAt: data.startedAt, device: cfg.deviceName, mode: data.migrations[migrationId].mode, notes: items.length })
    for (const item of items) {
      if (item.alias) await setAlias(root, item.mainPath, item.target)
    }
    return { journal: fresh, resumed: false, skipped, created: true }
  }

  // Per note ---------------------------------------------------------------------------------------------------------

  /** The note and its `.famd`, also one that was not there when the note was planned. */
  const lockPathsOf = (item) => {
    const planned = item.entries[layout.ENTRY.noteFamd]
    const { dir, stem } = splitStem(item.mainPath)
    return [...new Set([item.mainPath, ...(planned ? [planned] : item.kind === 'story' ? [] : [`${dir}${stem}.famd`])])]
  }
  /** Saved moments ago, side pages included. */
  const isBusy = async (item) => {
    for (const relative of [...lockPathsOf(item), ...(item.kind === 'pdf' ? sidePagesOf(item.mainPath) : [])]) if (await cfg.isBusy(relative)) return true
    return false
  }

  /** `other` is the `.famd` of `item`, planned as a page of its own and not written yet. */
  const plannedPage = (other, item) => other.kind === 'famd' && other.state === 'planned' && item.kind !== 'famd' && other.mainPath === `${splitStem(item.mainPath).dir}${splitStem(item.mainPath).stem}.famd`
  /**
   * A file that belongs to the note of `item` and is not on its list: handwriting, side pages, pictures or scenes made
   * since it was planned (or brought by the sync), also the PDF or text whose `.famd` was planned as a page. The note
   * is planned again with it. Null when the list is complete. Changed and deleted files are the caller's business.
   */
  const arrivedSince = async (root, journal, item) => {
    const loc = await locatorFor(root)
    const known = new Set(Object.keys(item.legacy))
    const has = async (relative) => (await fsp.lstat(await loc.physical(relative, item.mainPath)).catch(() => null))?.isFile() === true
    if (item.kind === 'story') return (await storyFiles(await loc.physical(item.mainPath), item.mainPath)).find((file) => !known.has(file.path))?.path ?? null
    const { dir, stem } = splitStem(item.mainPath)
    const claimedBy = (relative) => journal.items.find((other) => other !== item && !FINAL_STATES.has(other.state) && other.legacy[relative] !== undefined)
    const mains = []
    for (const extension of MAIN_EXTENSIONS) {
      // `X.PDF` is this note itself, also on a drive where `X.pdf` finds it.
      if (item.mainPath.slice(dir.length + stem.length).toLowerCase() === extension) mains.push(item.mainPath)
      else if (await has(`${dir}${stem}${extension}`)) mains.push(`${dir}${stem}${extension}`)
    }
    if (item.kind === 'famd') return mains[0] ?? null
    const famd = `${dir}${stem}.famd`
    const claim = claimedBy(famd)
    if (!known.has(famd) && (!claim || plannedPage(claim, item)) && await has(famd) && mains[await companionOwnerOf(loc, mains, famd)] === item.mainPath) return famd
    if (item.kind === 'pdf' && !item.entries[layout.ENTRY.sidePages]) for (const side of sidePagesOf(item.mainPath)) if (await has(side)) return side
    let text = ''
    const listed = []
    for (const entry of [layout.ENTRY.noteMd, layout.ENTRY.noteFamd]) {
      if (!item.entries[entry]) continue
      const body = await fsp.readFile(await loc.physical(item.entries[entry], item.mainPath), 'utf8').catch(() => '')
      text += `\n${body}`
      if (entry === layout.ENTRY.noteFamd) listed.push(...worksheetsOfFamd(body))
    }
    const ids = markerIds(text, listed)
    for (const [folder, wanted] of [['worksheets', ids.worksheets], ['assets', ids.ink]]) {
      if (!wanted.length) continue
      for (const file of await listDirFiles(root, `${INTERNAL}/${folder}`)) if (wanted.includes(idOfFile(file.name)) && !known.has(file.path)) return file.path
    }
    return null
  }

  /**
   * Before a note is planned again: the files a killed or interrupted run removed already come back from the backup.
   * Without them only what is new would be planned, as a note of its own without its PDF or text.
   */
  const putBackRemoved = async (root, item) => {
    for (const relative of Object.keys(item.legacy)) {
      if (item.keep.includes(relative)) continue
      const target = await at(root, relative, item.mainPath)
      const backup = backupPathOf(root, item, relative)
      if (await exists(target) || !await exists(backup) || await hashFileStreaming(backup) !== item.legacy[relative]) continue
      await fsp.mkdir(path.dirname(target), { recursive: true })
      const temporary = temporaryBeside(target)
      try {
        // A copy, never a link: what is written into the file later must not reach the backup.
        await fsp.copyFile(backup, temporary, fs.constants.COPYFILE_EXCL)
        const info = await fsp.stat(backup)
        await fsp.utimes(temporary, info.atime, info.mtime).catch(() => {})
        if (await moveExclusive(temporary, target) === 'moved') removedNow.delete(relative)
      } finally {
        await fsp.rm(temporary, { force: true }).catch(() => {})
      }
    }
  }

  const entriesMatch = async (archivePath, item) => {
    try {
      const { archive } = await store.readFanoteFile(archivePath)
      if (archive.kind !== item.kind || archive.readOnly) return false
      const all = await archive.readAll()
      const names = [...all.keys()].filter((name) => name !== layout.ENTRY.preview)
      const wanted = Object.keys(item.entries)
      if (names.length !== wanted.length) return false
      return wanted.every((entry) => all.has(entry) && sha256(all.get(entry)) === item.legacy[item.entries[entry]])
    } catch {
      return false
    }
  }

  /** Reads every legacy file of the item (from the vault, else from the backup) and checks the journal's hash. */
  const loadBytes = async (root, item) => {
    const bytes = new Map()
    for (const relative of Object.keys(item.legacy)) {
      let data = null
      try { data = await fsp.readFile(await at(root, relative)) } catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (data) {
        if (sha256(data) !== item.legacy[relative]) return { changed: relative }
      } else {
        try { data = await fsp.readFile(backupPathOf(root, item, relative)) } catch { return { missing: relative } }
        if (sha256(data) !== item.legacy[relative]) return { missing: relative }
      }
      bytes.set(relative, data)
    }
    return { bytes }
  }

  /**
   * Where the archive goes. A free name is used as is; an existing archive with the same entries is accepted as
   * written (resume, re-run); any other existing name is skipped: numbered `X (2)` in the conversion, `X (Konflikt ...)`
   * for stragglers and re-planned notes.
   */
  /** A readable archive without warnings: what the user may have edited, as opposed to a broken write of ours. */
  const isValidArchive = async (archivePath) => {
    try {
      const { archive } = await store.readFanoteFile(archivePath)
      if (archive.readOnly) return false
      await archive.readAll()
      return archive.warnings.length === 0
    } catch {
      return false
    }
  }
  const resolveTarget = async (root, journal, item) => {
    const taken = new Set(journal.items.filter((other) => other !== item && other.state !== 'reverted').map((other) => fold(other.target)))
    const base = item.desired.slice(0, -layout.FANOTE_EXTENSION.length)
    const stamped = conflictName(item.desired, new Date(cfg.now()))
    const nameFor = (number) => (item.naming === 'konflikt'
      ? (number === 2 ? stamped : stamped.replace(/\.fanote$/u, ` (${number}).fanote`))
      : `${base} (${number})${layout.FANOTE_EXTENSION}`)
    for (let number = 1; number < 1000; number += 1) {
      const name = number === 1 ? item.target : nameFor(number)
      if (number > 1 && (taken.has(fold(name)) || fold(name) === fold(item.target))) continue
      const physical = await at(root, name, item.mainPath)
      if (!await exists(physical)) return { target: name, existing: false }
      if (await entriesMatch(physical, item)) return { target: name, existing: true }
    }
    throw errorOf('no-free-name', `No free name for ${item.desired}`)
  }

  const renderFamilyPreview = async (root, item, entries) => {
    if (!cfg.renderPreview) return null
    const family = { kind: item.kind, title: path.basename(item.target, layout.FANOTE_EXTENSION), logicalPath: item.mainPath, target: item.target, entries, root }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), cfg.previewBudgetMs)
      Promise.resolve().then(() => cfg.renderPreview(family)).then(
        (bytes) => { clearTimeout(timer); resolve(bytes && bytes.length ? bytes : null) },
        () => { clearTimeout(timer); resolve(null) },
      )
    })
  }

  // An `excluded` note was never written: its legacy files stay, so it still shows what it references.
  const referencedElsewhere = (journal, item, relative) => journal.items.some((other) => other !== item
    && (!FINAL_STATES.has(other.state) || other.state === 'excluded') && other.legacy[relative] !== undefined && !other.keep.includes(relative))

  /**
   * Worksheet ids that legacy notes outside this run still show: notes that stay in the old format (a shared root, the
   * shared inbox, a read-only linked folder, a note too large to upload, one converted back) and notes no pass has
   * planned yet. Worksheets are stored by id, not by note: a duplicated folder's notes show the same files. Removing
   * such a file with the first note that is converted would take it from the note that stays (and, through the
   * delete mark, from every device). It stays in the vault; the archive holds its own copy. Read once per batch,
   * and only when a note with worksheet files is about to lose them.
   */
  const stayingWorksheets = new Map()
  const worksheetsOfStayingNotes = async (root, journal) => {
    if (stayingWorksheets.has(root)) return stayingWorksheets.get(root)
    const loc = await locatorFor(root)
    const claimed = new Set()
    for (const other of journal.items) if (!FINAL_STATES.has(other.state)) for (const relative of Object.keys(other.legacy)) claimed.add(relative)
    const { notes } = await findFamilies(root, await scanVault(root, loc), claimed, loc)
    const ids = new Set()
    for (const note of notes) {
      if (note.kind === 'story') continue
      for (const file of [note.kind === 'pdf' ? null : note.main, note.famd]) {
        if (!file) continue
        const text = await fsp.readFile(await loc.physical(file.path), 'utf8').catch(() => null)
        // Unreadable counts as showing everything: nothing is removed on a guess.
        if (text === null) { ids.add('*'); continue }
        for (const id of markerIds(text, worksheetsOfFamd(text)).worksheets) ids.add(id)
      }
    }
    stayingWorksheets.set(root, ids)
    return ids
  }
  const WORKSHEETS_PREFIX = `${INTERNAL}/worksheets/`
  const shownByStayingNote = async (root, journal, relative) => {
    if (!relative.startsWith(WORKSHEETS_PREFIX)) return false
    const ids = await worksheetsOfStayingNotes(root, journal)
    return ids.has('*') || ids.has(idOfFile(path.posix.basename(relative)))
  }

  const removeEmptyDirs = async (root, relative, stopAt) => {
    let current = path.posix.dirname(relative)
    while (current.length > stopAt.length) {
      try { await fsp.rmdir(await at(root, current, relative)) } catch { return }
      current = path.posix.dirname(current)
    }
    await fsp.rmdir(await at(root, stopAt, relative)).catch(() => {})
  }

  /** The locked part of one note. Returns 'removed' | 'replan' | 'gone'. */
  const convertLocked = async (root, journal, item) => {
    const backupId = item.migrationId
    const removable = Object.keys(item.legacy).filter((relative) => !item.keep.includes(relative))
    // 1. bytes of the legacy files (or of the backup for files an interrupted run already removed)
    let bytes = null
    if (item.state === 'planned') {
      const loaded = await loadBytes(root, item)
      if (loaded.changed || (!loaded.missing && await arrivedSince(root, journal, item))) return 'replan'
      if (loaded.missing) {
        // A legacy file vanished (deleted or moved by the user) before anything was written and it is in no backup:
        // there is nothing left to convert for this plan. The item is retired (not a failure that blocks the run); any
        // legacy file still in the vault is planned again by the run's "new notes" pass.
        item.state = 'superseded'
        item.error = `legacy file missing: ${loaded.missing}`
        journal.touch()
        return 'gone'
      }
      bytes = loaded.bytes
      // 2. backup before anything is touched
      let renamedBackup = false
      for (const relative of removable) {
        if (await exists(await at(root, relative, item.mainPath))) renamedBackup = String(await backupFile(root, item, relative, item.legacy[relative])).startsWith('renamed') || renamedBackup
      }
      if (renamedBackup) await journal.flush()
      // 3. write the archive. One this note wrote in an earlier try that does not hold its legacy bytes: when it is a
      // valid archive, it is the live note and was edited since (never replaced by the older legacy bytes): it stays
      // and the legacy version is written under a Konflikt name. One that is broken (a failed write) goes into the
      // backup, so the name is used again instead of a numbered duplicate.
      const written = await at(root, item.target, item.mainPath)
      if (item.wroteTarget && await exists(written) && !await entriesMatch(written, item)) {
        if (await isValidArchive(written)) item.naming = 'konflikt'
        else await moveAside(root, backupId, item.target)
      }
      const resolved = await resolveTarget(root, journal, item)
      if (resolved.target !== item.target) {
        item.target = resolved.target
        item.alias = item.naming === 'numbered'
        await journal.flush()
        if (item.alias) await setAlias(root, item.mainPath, item.target)
      }
      // An archive that already holds exactly these bytes: this legacy file is a leftover (a copy that came back), not
      // a note that was converted now.
      if (resolved.existing && !item.wroteTarget) item.adopted = true
      if (!resolved.existing) {
        const entries = new Map()
        for (const [entry, relative] of Object.entries(item.entries)) entries.set(entry, new Uint8Array(bytes.get(relative).buffer, bytes.get(relative).byteOffset, bytes.get(relative).byteLength))
        const previewBytes = await renderFamilyPreview(root, item, entries)
        let preview
        if (previewBytes) { entries.set(layout.ENTRY.preview, previewBytes); preview = 'current' } else {
          entries.set(layout.ENTRY.preview, store.placeholderPreviewPdf())
          preview = { source: store.PLACEHOLDER_PREVIEW_SOURCE }
        }
        const { bytes: archiveBytes, manifest } = await core.writeFanote({
          kind: item.kind,
          title: path.basename(item.target, layout.FANOTE_EXTENSION),
          created: item.created,
          modified: item.modified,
          generator: store.generatorFor(cfg.appVersion),
          entries,
          preview,
          ...(item.legacyExtension ? { legacyExtension: item.legacyExtension } : {}),
        })
        // Next to the legacy files: in the linked folder's location when the note lives there.
        const archivePath = await at(root, item.target, item.mainPath)
        await fsp.mkdir(path.dirname(archivePath), { recursive: true })
        try {
          await store.writeFanoteFile(archivePath, archiveBytes, { exclusive: true, expectedEntries: entries })
        } catch (error) {
          // Someone created the name between the check and the publish: decide again on the next pass.
          if (error?.code === 'EEXIST') return 'retry'
          throw error
        }
        item.wroteTarget = true
        item.contentHash = manifest.contentHash
      }
      item.state = 'written'
      journal.touch()
    }
    // 4. verify what is on disk against the legacy hashes
    if (item.state === 'written') {
      const { archive } = await store.readFanoteFile(await at(root, item.target, item.mainPath))
      const all = await archive.readAll()
      if (archive.warnings.length) throw errorOf('verify-failed', `${item.target}: ${archive.warnings.map((w) => w.code).join(',')}`)
      const names = [...all.keys()].filter((name) => name !== layout.ENTRY.preview)
      if (names.length !== Object.keys(item.entries).length) throw errorOf('verify-failed', `${item.target}: entry set differs`)
      for (const [entry, relative] of Object.entries(item.entries)) {
        const got = all.get(entry)
        if (!got || sha256(got) !== item.legacy[relative]) throw errorOf('verify-failed', `${item.target}: ${entry} differs from the legacy file`)
      }
      item.contentHash = archive.manifest.contentHash
      item.state = 'verified'
      journal.touch()
    }
    // 5. remove the legacy files (the backup holds them). Every file is checked before the first one goes: a note
    // edited meanwhile is planned again whole, never left half removed.
    if (await arrivedSince(root, journal, item)) return 'replan'
    const toRemove = []
    let renamedBackup = false
    for (const relative of removable) {
      if (referencedElsewhere(journal, item, relative)) continue
      const target = await at(root, relative, item.mainPath)
      if (!await exists(target)) continue
      if (await shownByStayingNote(root, journal, relative)) continue
      // The backup must hold these very bytes before the file goes (a backup of other content under the same path
      // makes the file get its own backup name).
      const backup = backupPathOf(root, item, relative)
      if (!await exists(backup) || await hashFileStreaming(backup) !== item.legacy[relative]) {
        renamedBackup = String(await backupFile(root, item, relative, item.legacy[relative])).startsWith('renamed') || renamedBackup
      }
      if (await hashFileStreaming(target) !== item.legacy[relative]) return 'replan'
      toRemove.push(relative)
    }
    if (renamedBackup) await journal.flush()
    let keptEdited = false
    for (const relative of toRemove) {
      const file = await at(root, relative, item.mainPath)
      // A save may have landed since the check above: look again right before the file goes, keep it when it changed.
      if (await hashFileStreaming(file).catch(() => null) !== item.legacy[relative]) { keptEdited = true; continue }
      await fsp.unlink(file)
      removedNow.add(relative)
      if (item.kind === 'story') await removeEmptyDirs(root, relative, item.mainPath)
    }
    if (keptEdited) return 'replan'
    item.state = 'removed'
    delete item.error
    journal.touch()
    return 'removed'
  }

  const replanItems = async (root, journal, replans, options = {}) => {
    const kept = new Set()
    for (const item of replans) {
      await putBackRemoved(root, item)
      item.state = 'superseded'
      // Its `.famd`, planned as a page of its own by an earlier version, joins it.
      for (const other of journal.items) if (plannedPage(other, item)) other.state = 'superseded'
      // The archive this note wrote holds the old legacy bytes (also in the backup): it goes into the backup, so the
      // edited note is converted under its own name instead of beside a stale twin.
      const written = await at(root, item.target, item.mainPath)
      if (item.wroteTarget && await exists(written)) {
        if (await entriesMatch(written, item)) {
          await moveAside(root, item.migrationId, item.target)
          removedNow.add(item.target)
        } else kept.add(item.mainPath)
      }
    }
    const claimed = new Set()
    for (const item of journal.items) if (item.migrationId === journal.data.id && !FINAL_STATES.has(item.state)) for (const relative of Object.keys(item.legacy)) claimed.add(relative)
    const { items: fresh } = await planItems(root, journal, journal.data.id, 'numbered', claimed, options)
    // Notes found during a run (new, edited, or visible since a fix, like linked folders after beta.5) are backed up in
    // their own folder of the run, so no file of theirs meets a backup the run already made under the same path.
    const backupSub = `found-${crypto.randomBytes(6).toString('hex')}`
    for (const item of fresh) item.backupSub = backupSub
    const useNaming = (item) => (kept.has(item.mainPath) || journal.migration.mode === 'straggler' ? 'konflikt' : 'numbered')
    for (const item of fresh) {
      item.naming = useNaming(item)
      if (item.alias) await setAlias(root, item.mainPath, item.target)
    }
    journal.items.push(...fresh)
    if (replans.length) await journal.flush()
    journal.migration.notes = journal.items.filter((item) => item.migrationId === journal.data.id && item.state !== 'superseded').length
    return fresh.length
  }

  // Run --------------------------------------------------------------------------------------------------------------

  const summarize = (journal) => {
    const own = journal ? journal.items.filter((item) => item.migrationId === journal.data.id && item.state !== 'superseded') : []
    const count = (state) => own.filter((item) => item.state === state).length
    const done = count('removed')
    const failed = count('failed')
    return {
      migrationId: journal ? journal.data.id : null,
      mode: journal ? journal.migration.mode : null,
      total: own.length,
      done,
      failed,
      pending: own.length - done - failed,
      finished: Boolean(journal?.migration.finishedAt),
      reverted: Boolean(journal?.migration.revertedAt),
    }
  }

  /**
   * A note whose conversion threw. Below MAX_ATTEMPTS it is tried again (in this run's next pass); then it stays in
   * the legacy format: its own archive, a duplicate of the legacy files that stay, goes into the backup. Returns
   * 'retry' or 'failed'.
   */
  const settleFailure = async (root, item, error) => {
    item.attempts = (item.attempts || 0) + 1
    item.error = String(error?.message || error)
    const removable = Object.keys(item.legacy).filter((relative) => !item.keep.includes(relative))
    let partlyRemoved = false
    for (const relative of removable) if (!await exists(await at(root, relative, item.mainPath))) partlyRemoved = true
    if (item.attempts < MAX_ATTEMPTS) {
      // written -> planned (the archive is written again under the same name); verified keeps its verified archive.
      if (item.state === 'written' || item.state === 'failed') item.state = 'planned'
      return 'retry'
    }
    // Some legacy files are gone already (only after the archive was verified): the archive holds the note and stays.
    item.failedAt = partlyRemoved ? 'verified' : 'planned'
    const written = await at(root, item.target, item.mainPath).catch(() => null)
    if (!partlyRemoved && item.wroteTarget && written && await exists(written).catch(() => false)) {
      try {
        if (await entriesMatch(written, item)) {
          await moveAside(root, item.migrationId, item.target)
          removedNow.add(item.target)
        }
      } catch { /* the archive stays; the legacy files stay too */ }
    }
    item.state = 'failed'
    return 'failed'
  }

  /**
   * Converts up to `limit` notes of the current migration (planning it first when needed). Safe to call repeatedly:
   * the renderer calls it once per batch of 50 and syncs in between. Returns the progress summary plus
   * `{ converted, deferred, stopped, empty, skipped, removedPaths }`. `removedPaths` lists the vault paths this call
   * removed (legacy files, archives moved into the backup); the renderer marks them deleted for sync.
   * Options: `exclude` (shared roots), `maxArchiveBytes`, `explicit` (see planItems), `stragglers`.
   */
  const runBatch = async (root, { limit = BATCH_SIZE, stragglers = false, exclude = [], maxArchiveBytes = 0, explicit = false } = {}) => {
    if (running.has(root)) throw errorOf('busy', 'Die Umwandlung läuft bereits.')
    running.add(root)
    removedNow = new Set()
    locators.delete(root)
    stayingWorksheets.delete(root)
    try {
      await repairQuietly(root)
      const prepared = await prepare(root, { stragglers, exclude, maxArchiveBytes, explicit })
      if (prepared.empty || !prepared.journal) return { ...summarize(prepared.journal), converted: 0, deferred: 0, stopped: false, empty: true, skipped: prepared.skipped, removedPaths: [] }
      const { journal } = prepared
      const every = Math.max(cfg.journalEvery, Math.ceil(journal.items.length / 250))
      let converted = 0
      /** Of `converted`: legacy files whose archive existed already with the same bytes (only removed, nothing new). */
      let duplicates = 0
      let deferred = 0
      let stopped = false
      const deferredItems = new Set()
      const skippedNow = []
      // Bounded: a note is retried at most MAX_ATTEMPTS times, and a pass without progress ends the run.
      for (let pass = 0; pass < MAX_ATTEMPTS + 3; pass += 1) {
        const pending = journal.items.filter((item) => item.migrationId === journal.data.id && OPEN_STATES.has(item.state) && !deferredItems.has(item))
        const replans = []
        let retried = 0
        for (const item of pending) {
          if (converted >= limit) break
          if (cfg.shouldStop()) { stopped = true; break }
          let outcome
          try {
            let busy = (await locatorFor(root)).offlineUnder(item.mainPath)
            busy = busy || await isBusy(item)
            if (busy) outcome = 'deferred'
            else if (!await writableFor(root, item.mainPath)) {
              // The linked folder became read-only after planning: settled now (waiting would keep the run open
              // forever). Nothing was written: the note stays in the old format. An archive already written stays
              // beside its legacy files (failed, tried again by a later run).
              cfg.log('fanote conversion: the linked folder of a note is read-only; it stays in the old format', { path: item.mainPath, state: item.state })
              if (item.state === 'planned') { item.state = 'excluded'; item.error = 'read-only' } else {
                item.attempts = (item.attempts || 0) + 1
                item.error = 'read-only'
                item.failedAt = item.state === 'verified' ? 'verified' : 'planned'
                item.state = 'failed'
              }
              journal.touch()
              skippedNow.push({ path: item.mainPath, reason: 'read-only' })
              outcome = 'skipped'
            }
            else outcome = await cfg.withNoteLock(lockPathsOf(item), () => convertLocked(root, journal, item))
          } catch (error) {
            cfg.log('fanote conversion failed for a note', { path: item.mainPath, error: String(error?.message || error) })
            if (error?.code === 'ENOSPC') { await journal.flush(); throw error }
            outcome = await settleFailure(root, item, error)
            journal.touch()
          }
          if (outcome === 'deferred') { deferredItems.add(item); deferred += 1 } else if (outcome === 'replan') replans.push(item)
          else if (outcome === 'retry') retried += 1
          else if (outcome === 'removed') { converted += 1; if (item.adopted) duplicates += 1 }
          await journal.maybeFlush(every)
          await sleepTick()
        }
        if (stopped || converted >= limit) {
          if (replans.length) await replanItems(root, journal, replans, { exclude, maxArchiveBytes, explicit })
          break
        }
        if (replans.length) await replanItems(root, journal, replans, { exclude, maxArchiveBytes, explicit })
        else {
          // New legacy notes that appeared during the run join the migration.
          const added = await replanItems(root, journal, [], { exclude, maxArchiveBytes, explicit })
          if (!added && !retried) break
        }
      }
      const open = journal.items.some((item) => item.migrationId === journal.data.id && OPEN_STATES.has(item.state))
      if (!open && !stopped) {
        journal.migration.finishedAt = new Date(cfg.now()).toISOString()
        await writeBackupInfo(root, journal.data.id, { finishedAt: journal.migration.finishedAt, notes: summarize(journal).total }).catch(() => {})
      }
      await journal.flush()
      return { ...summarize(journal), converted, duplicates, deferred, stopped, empty: false, skipped: [...(prepared.skipped || []), ...skippedNow], removedPaths: [...removedNow] }
    } finally {
      running.delete(root)
    }
  }

  /** The whole conversion: batches of 50 with `onBatch` (sync, lease heartbeat) between them. */
  const convertVault = async (root, options = {}) => {
    let last
    let total = 0
    let duplicates = 0
    const removed = new Set()
    for (let round = 0; round < 100_000; round += 1) {
      last = await runBatch(root, { ...options, limit: cfg.batchSize })
      total += last.converted
      duplicates += last.duplicates || 0
      for (const relative of last.removedPaths || []) removed.add(relative)
      if (last.empty || last.finished || last.stopped) break
      if (!last.converted) break
      await cfg.onBatch({ done: last.done, total: last.total, removedPaths: last.removedPaths })
    }
    return { ...last, converted: total, duplicates, removedPaths: [...removed] }
  }

  /** Legacy notes that appear after the conversion (11.4). Does nothing while a conversion is still in progress. */
  const convertStragglers = async (root, options = {}) => {
    const journal = await loadJournal(root)
    if (migrationOpen(journal)) return { skipped: 'in-progress', converted: 0, removedPaths: [] }
    return convertVault(root, { ...options, stragglers: true })
  }

  /**
   * Of `paths`, the legacy files a conversion removed (an item in state removed) that are still absent: a run that
   * was killed between the delete and the renderer's delete mark leaves them looking "vanished" to sync.
   */
  const removedByConversion = async (root, paths) => {
    const journal = await loadJournal(root)
    if (!journal || !Array.isArray(paths)) return []
    const asked = new Set(paths.filter((value) => typeof value === 'string'))
    const result = []
    for (const item of journal.items) {
      if (item.state !== 'removed') continue
      for (const relative of Object.keys(item.legacy)) {
        if (!asked.has(relative) || item.keep.includes(relative)) continue
        if (!await exists(await at(root, relative, item.mainPath))) result.push(relative)
      }
    }
    return [...new Set(result)]
  }

  /**
   * Before the server is asked to close its gate (claim): what a run would convert, and whether there is room. Reads
   * only file sizes (no hashes, nothing written). Throws `no-space`.
   */
  const preflight = async (root, { exclude = [], maxArchiveBytes = 0 } = {}) => {
    const journal = await loadJournal(root)
    const claimed = new Set()
    if (journal) for (const item of journal.items) if (!FINAL_STATES.has(item.state) && item.state !== 'failed') for (const relative of Object.keys(item.legacy)) claimed.add(relative)
    const loc = await locatorFor(root)
    const scan = await scanVault(root, loc)
    const prefixes = normalizePrefixes(exclude)
    const { notes } = await findFamilies(root, scan, claimed, loc)
    let bytes = 0
    let total = 0
    const tooLarge = []
    for (const note of notes) {
      if (underPrefix(note.main.path, prefixes)) continue
      const size = note.kind === 'story' ? note.main.files.reduce((sum, file) => sum + file.size, 0) : (note.main.size || 0) + (note.famd?.size || 0)
      if (maxArchiveBytes && size > maxArchiveBytes) { tooLarge.push({ path: note.main.path, bytes: size }); continue }
      bytes += size
      total += 1
    }
    const open = journal ? journal.items.filter((item) => item.migrationId === journal.data.id && OPEN_STATES.has(item.state)).length : 0
    if (!total) return { total: open, bytes: 0, needed: 0, free: null, tooLarge }
    const hardLinks = await hardLinksWork(root)
    const needed = Math.ceil(bytes * (SPACE_FACTOR + (hardLinks ? 0 : 1)))
    const free = await cfg.freeBytes(root)
    if (free < needed) throw errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.', { needed, free })
    return { total: total + open, bytes, needed, free, tooLarge }
  }

  const status = async (root) => {
    const journal = await loadJournal(root)
    if (!journal) return { phase: 'none', total: 0, done: 0, failed: 0, pending: 0, migrationId: null }
    const summary = summarize(journal)
    const runs = Object.values(journal.data.migrations)
    // An undo that started and did not finish (a note it could not convert back): no automatic run converts again.
    const revertPending = runs.some((run) => run.revertStartedAt && !run.revertedAt)
    const open = runs.filter((run) => !run.revertedAt).length
    return { ...summary, phase: summary.reverted ? 'reverted' : summary.finished ? 'finished' : 'running', startedAt: journal.migration.startedAt, finishedAt: journal.migration.finishedAt || null, revertPending, runsToRevert: open }
  }

  // Convert back -----------------------------------------------------------------------------------------------------

  const writeExclusive = async (target, data) => {
    await fsp.mkdir(path.dirname(target), { recursive: true })
    const handle = await fsp.open(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600)
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  /** The note's legacy family in `targetDir`, in the vault layout (section 3). Existing files are never overwritten. */
  const exportLegacy = async (archivePath, targetDir) => {
    const { archive } = await store.readFanoteFile(archivePath)
    if (!archive.kind) throw errorOf('unknown-kind', 'Dieses Notizformat kennt diese Version nicht.')
    const all = await archive.readAll()
    const base = path.basename(archivePath)
    let stem = base.slice(0, -layout.FANOTE_EXTENSION.length)
    const legacyExtension = archive.manifest.legacyExtension
    const plan = (name) => layout.legacyPathsForArchive(`${name}${layout.FANOTE_EXTENSION}`, archive.kind, archive.names, legacyExtension)
    // One free name for the whole family, so a partial overlap with existing files never mixes two notes.
    const mainPaths = (name) => plan(name).filter((entry) => entry.legacyPath && !entry.sharedAsset && !entry.legacyPath.startsWith(`${INTERNAL}/`)).map((entry) => entry.legacyPath)
    for (let number = 2; (await Promise.all(mainPaths(stem).map((relative) => exists(abs(targetDir, relative))))).some(Boolean); number += 1) {
      stem = `${base.slice(0, -layout.FANOTE_EXTENSION.length)} (${number})`
    }
    await fsp.mkdir(targetDir, { recursive: true })
    const written = []
    const skipped = []
    for (const { entry, legacyPath, sharedAsset } of plan(stem)) {
      const data = all.get(entry)
      const relative = legacyPath || `${INTERNAL}/fanote-extras/${stem}/${entry}`
      const target = abs(targetDir, relative)
      if (await exists(target)) {
        if (sharedAsset || legacyPath?.startsWith(`${INTERNAL}/`)) { skipped.push(relative); continue }
        throw errorOf('exists', `${relative} existiert bereits.`)
      }
      await writeExclusive(target, data)
      if (sha256(await fsp.readFile(target)) !== sha256(data)) throw errorOf('verify-failed', `${relative} wurde nicht korrekt geschrieben.`)
      written.push(relative)
    }
    return { directory: targetDir, written, skipped }
  }

  const listBackups = async (root) => {
    let names
    try { names = await fsp.readdir(abs(root, BACKUP_ROOT), { withFileTypes: true }) } catch { return [] }
    const journal = await loadJournal(root)
    const result = []
    for (const entry of names) {
      if (!entry.isDirectory() || !/^[a-z0-9-]{8,64}$/u.test(entry.name)) continue
      const directory = path.join(backupDirOf(root, entry.name))
      const info = await readJson(path.join(directory, BACKUP_INFO)) || {}
      const stat = await fsp.stat(directory).catch(() => null)
      let files = 0
      let bytes = 0
      const walk = async (dir) => {
        for (const child of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          if (child.isDirectory()) await walk(path.join(dir, child.name))
          else if (child.isFile() && child.name !== BACKUP_INFO) { files += 1; bytes += (await fsp.stat(path.join(dir, child.name)).catch(() => ({ size: 0 }))).size }
        }
      }
      await walk(directory)
      const createdAt = info.createdAt || (stat ? new Date(stat.mtimeMs).toISOString() : null)
      const ageDays = createdAt ? Math.floor((cfg.now() - Date.parse(createdAt)) / 86_400_000) : 0
      const migration = journal?.data.migrations[entry.name]
      result.push({
        id: entry.name,
        createdAt,
        device: info.device || null,
        notes: info.notes ?? migration?.notes ?? null,
        files,
        bytes,
        ageDays,
        offerDelete: ageDays >= BACKUP_OFFER_DELETE_DAYS,
        reverted: Boolean(migration?.revertedAt),
        inProgress: Boolean(migration && !migration.finishedAt && !migration.revertedAt),
        // Only a run of this device can be restored from its backup.
        revertible: Boolean(migration && !migration.revertedAt),
      })
    }
    return result.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  const deleteBackup = async (root, id) => {
    if (!/^[a-z0-9-]{8,64}$/u.test(String(id))) throw errorOf('bad-id', 'Ungültige Sicherung.')
    const journal = await loadJournal(root)
    if (journal && journal.data.migrations[id] && !journal.data.migrations[id].finishedAt && !journal.data.migrations[id].revertedAt) {
      throw errorOf('in-progress', 'Die Umwandlung läuft noch; ihre Sicherung bleibt erhalten.')
    }
    await fsp.rm(backupDirOf(root, id), { recursive: true, force: true })
    if (journal?.data.migrations[id]) { journal.data.migrations[id].backupDeleted = true; await journal.flush() }
    return { deleted: id }
  }

  const archiveMatchesJournal = async (archivePath, item) => {
    if (!await exists(archivePath)) return { present: false }
    try {
      const { archive } = await store.readFanoteFile(archivePath)
      const all = await archive.readAll()
      const unchanged = await entriesMatch(archivePath, item)
      return { present: true, archive, all, unchanged }
    } catch {
      return { present: true, unreadable: true, unchanged: false }
    }
  }

  const moveAside = async (root, id, relative) => {
    const destination = path.join(backupDirOf(root, id), 'edited-archives', ...relative.split('/'))
    await fsp.mkdir(path.dirname(destination), { recursive: true })
    let final = destination
    for (let number = 2; await exists(final); number += 1) final = `${destination}.${number}`
    const source = await at(root, relative)
    try { await fsp.rename(source, final) } catch (error) {
      if (error?.code !== 'EXDEV') throw error
      await fsp.copyFile(source, final, fs.constants.COPYFILE_EXCL)
      await fsp.unlink(source)
    }
  }

  /**
   * Whole-vault undo (11.5): every run that is not converted back yet, newest first (`migrationId` = only that run,
   * "Diese Sicherung wiederherstellen"). Per note: unchanged since the conversion -> restore the backup files and
   * remove the archive; edited since -> write the legacy family from the current archive and move the archive into
   * the backup. A converted note whose archive is gone (renamed, moved or deleted since) is not brought back: that
   * would undo the user's rename or delete; its files stay in the backup (`gone`). Anything that cannot be done
   * safely (a legacy name taken by other content, a missing backup) is reported and the archive stays.
   * `removedPaths`: archives this call removed or moved into the backup (the renderer marks them deleted for sync).
   */
  /**
   * One archive the journal does not cover (another device's run, a new archive note, one a sync brought in), back
   * into its legacy family in place: the files are written next to it (a taken name gets ` (2)` for the whole family,
   * nothing is overwritten), read back and compared, then the archive moves into the backup `backupId`.
   */
  const revertArchiveInPlace = async (root, relative, backupId) => {
    const { archive } = await store.readFanoteFile(await at(root, relative))
    if (!archive.kind) throw errorOf('unknown-kind', 'Dieses Notizformat kennt diese Version nicht.')
    const all = await archive.readAll()
    const dir = path.posix.dirname(relative) === '.' ? '' : `${path.posix.dirname(relative)}/`
    const baseStem = path.posix.basename(relative).slice(0, -layout.FANOTE_EXTENSION.length)
    const planFor = (stem) => layout.legacyPathsForArchive(`${dir}${stem}${layout.FANOTE_EXTENSION}`, archive.kind, archive.names, archive.manifest.legacyExtension)
      .map(({ entry, legacyPath, sharedAsset }) => ({ entry, sharedAsset, relative: legacyPath || `${INTERNAL}/fanote-extras/${dir}${stem}/${entry}` }))
    const usable = async (planned) => {
      for (const { entry, relative: file, sharedAsset } of planned) {
        if (sharedAsset || !await exists(await at(root, file, relative))) continue
        if (await hashFileStreaming(await at(root, file, relative)) !== sha256(all.get(entry))) return false
      }
      return true
    }
    let planned = planFor(baseStem)
    for (let number = 2; !await usable(planned); number += 1) {
      if (number > 1000) throw errorOf('exists', `Für ${relative} gibt es keinen freien Namen.`)
      planned = planFor(`${baseStem} (${number})`)
    }
    const main = planned.find((item) => !item.sharedAsset && !item.relative.startsWith(`${INTERNAL}/`))?.relative ?? relative
    return cfg.withNoteLock([main], async () => {
      const written = []
      for (const { entry, relative: file } of planned) {
        const destination = await at(root, file, relative)
        if (await exists(destination)) continue
        await writeExclusive(destination, all.get(entry))
        if (sha256(await fsp.readFile(destination)) !== sha256(all.get(entry))) throw errorOf('verify-failed', `${file} wurde nicht korrekt geschrieben.`)
        written.push(file)
      }
      await moveAside(root, backupId, relative)
      return { main, written }
    })
  }

  /** The whole-vault undo's last step: every archive still in the vault goes back (`result` collects the outcome). */
  const revertRemainingArchives = async (root, result, skip) => {
    const { archives } = await scanVault(root, await locatorFor(root))
    const todo = [...archives].filter((relative) => !skip.has(relative)).sort()
    if (todo.length) {
      const backupId = newMigrationId()
      await writeBackupInfo(root, backupId, { createdAt: new Date(cfg.now()).toISOString(), device: cfg.deviceName, notes: todo.length, kind: 'undo-archives' }).catch(() => {})
      for (const relative of todo) {
        if (cfg.shouldStop()) { result.stopped = true; break }
        try {
          await revertArchiveInPlace(root, relative, backupId)
          result.rewritten += 1
          result.removedPaths.push(relative)
        } catch (error) {
          result.failed.push({ path: relative, error: String(error?.message || error) })
        }
      }
      result.total += todo.length
    }
    result.remainingArchives = [...(await scanVault(root, await locatorFor(root))).archives].sort()
  }

  const revertVault = async (root, migrationId = null, { allArchives = false } = {}) => {
    if (running.has(root)) throw errorOf('busy', 'Die Umwandlung läuft bereits.')
    running.add(root)
    locators.delete(root)
    try {
      await repairQuietly(root)
      const journal = await loadJournal(root)
      if (!journal && (migrationId || !allArchives)) throw errorOf('no-journal', 'Es gibt keine Umwandlung, die rückgängig gemacht werden kann.')
      if (!journal) {
        // No run on this device: the archives came from other devices (or are new archive notes).
        const result = { migrationId: null, migrations: [], restored: 0, rewritten: 0, gone: [], failed: [], total: 0, removedPaths: [] }
        await revertRemainingArchives(root, result, new Set())
        return result
      }
      // A backup folder that is not a run (an undo's archives, a leftover folder) is never "restored": an undo of
      // nothing would still let a synced account step back to the old format while every device keeps archives.
      if (migrationId && !journal.data.migrations[migrationId]) throw errorOf('no-run', 'Diese Sicherung gehört zu keiner Umwandlung und kann nicht wiederhergestellt werden.')
      const runs = migrationId ? [migrationId] : Object.keys(journal.data.migrations).filter((id) => !journal.data.migrations[id].revertedAt)
      const runSet = new Set(runs)
      const settled = new Set(['reverted', 'superseded', 'excluded'])
      const items = journal.items.filter((item) => runSet.has(item.migrationId) && !settled.has(item.state))
      const result = { migrationId: migrationId || journal.data.id, migrations: runs, restored: 0, rewritten: 0, gone: [], failed: [], total: items.length, removedPaths: [] }
      for (const id of runs) if (journal.data.migrations[id]) journal.data.migrations[id].revertStartedAt ??= new Date(cfg.now()).toISOString()
      await journal.flush()
      let handled = 0
      const every = Math.max(cfg.journalEvery, Math.ceil(items.length / 250))
      for (const item of items.reverse()) {
        if (cfg.shouldStop()) { result.stopped = true; break }
        const id = item.migrationId
        const removable = Object.keys(item.legacy).filter((relative) => !item.keep.includes(relative))
        const outcome = await cfg.withNoteLock([item.mainPath], async () => {
          if ((await locatorFor(root)).offlineUnder(item.mainPath)) return { error: 'Der verknüpfte Ordner dieser Notiz ist gerade nicht erreichbar.' }
          const target = await at(root, item.target, item.mainPath)
          const state = await archiveMatchesJournal(target, item)
          const backup = (relative) => backupPathOf(root, item, relative)
          if (!state.present && item.state === 'removed') {
            // Renamed, moved or deleted after the conversion: bringing the old files back would duplicate the
            // renamed note or undo the delete. The backup keeps them.
            let missing = 0
            for (const relative of removable) if (!await exists(await at(root, relative, item.target))) missing += 1
            if (missing) return { gone: true }
          }
          const edited = state.present && !state.unchanged && !state.unreadable
          if (!edited) {
            // Restore the backup files (an interrupted conversion may have left some in place).
            for (const relative of removable) {
              const destination = await at(root, relative, item.target)
              if (await exists(destination)) {
                if (await hashFileStreaming(destination) !== item.legacy[relative]) return { error: `${relative} exists with different content` }
                continue
              }
              if (!await exists(backup(relative))) return { error: `backup missing: ${relative}` }
              await fsp.mkdir(path.dirname(destination), { recursive: true })
              await fsp.copyFile(backup(relative), destination, fs.constants.COPYFILE_EXCL)
              if (await hashFileStreaming(destination) !== item.legacy[relative]) { await fsp.rm(destination, { force: true }); return { error: `${relative} was not restored correctly` } }
            }
            if (state.present) {
              if (state.unreadable) await moveAside(root, id, item.target)
              else await fsp.unlink(target)
              return { restored: true, removed: item.target }
            }
            return { restored: true }
          }
          // Edited since: the current archive wins; the backup keeps the original files.
          const mapped = layout.legacyPathsForArchive(item.desired, state.archive.kind, state.archive.names, state.archive.manifest.legacyExtension)
          const planned = []
          for (const { entry, legacyPath, sharedAsset } of mapped) {
            const relative = item.entries[entry] || legacyPath || `${INTERNAL}/fanote-extras/${path.posix.basename(item.desired, layout.FANOTE_EXTENSION)}/${entry}`
            planned.push({ entry, relative, sharedAsset })
          }
          for (const { entry, relative, sharedAsset } of planned) {
            const destination = await at(root, relative, item.target)
            if (await exists(destination)) {
              if (sha256(await fsp.readFile(destination)) === sha256(state.all.get(entry))) continue
              if (sharedAsset) continue
              return { error: `${relative} exists with different content` }
            }
          }
          for (const { entry, relative } of planned) {
            const destination = await at(root, relative, item.target)
            if (await exists(destination)) continue
            await writeExclusive(destination, state.all.get(entry))
            if (sha256(await fsp.readFile(destination)) !== sha256(state.all.get(entry))) return { error: `${relative} was not written correctly` }
          }
          await moveAside(root, id, item.target)
          return { rewritten: true, removed: item.target }
        }).catch((error) => ({ error: String(error?.message || error) }))
        if (outcome.error) result.failed.push({ path: item.mainPath, error: outcome.error })
        else {
          item.state = 'reverted'
          if (outcome.gone) { item.revertGone = true; result.gone.push(item.mainPath) } else if (outcome.restored) result.restored += 1
          else result.rewritten += 1
          if (outcome.removed) result.removedPaths.push(outcome.removed)
          journal.touch()
          if (item.alias) await setAlias(root, item.mainPath, null)
        }
        handled += 1
        await journal.maybeFlush(every)
        if (handled % cfg.batchSize === 0) await cfg.onBatch({ done: handled, total: items.length, removedPaths: result.removedPaths })
      }
      if (!result.stopped) {
        for (const id of runs) {
          const migration = journal.data.migrations[id]
          if (!migration || migration.revertedAt) continue
          if (journal.items.some((item) => item.migrationId === id && !settled.has(item.state))) continue
          migration.revertedAt = new Date(cfg.now()).toISOString()
          await writeBackupInfo(root, id, { revertedAt: migration.revertedAt }).catch(() => {})
        }
      }
      await journal.flush()
      // The whole account (`allArchives`, not one backup): what the journal does not cover goes back too (review 2,
      // H2), since an archive left in a synced vault waits unsynced once the account is back in the old format. A
      // local vault keeps archives it had before (they work there). Archives of this device's runs that could not be
      // converted back are left as they are and reported.
      if (allArchives && !migrationId && !result.stopped) {
        const failedNotes = new Set(result.failed.map((entry) => entry.path))
        await revertRemainingArchives(root, result, new Set(journal.items.filter((item) => failedNotes.has(item.mainPath)).map((item) => item.target)))
      }
      return result
    } finally {
      running.delete(root)
    }
  }

  /** The .fanote archives in the vault now (the undo waits for none before the server's `done`). */
  const listArchives = async (root) => ({ paths: [...(await scanVault(root, await locatorFor(root))).archives].sort() })

  // Repair of 2026.12.1-beta.5 ---------------------------------------------------------------------------------------

  /** Entries of an archive without the preview (which beta.5 may have rendered from another file). */
  const contentEntries = async (file) => {
    const { archive } = await store.readFanoteFile(file)
    const all = await archive.readAll()
    all.delete(layout.ENTRY.preview)
    return { archive, all }
  }
  const sameBytes = (a, b) => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0

  /**
   * Version 2026.12.1-beta.5 converted the vault folder hidden behind a linked folder (copies left there from before
   * the folder was linked) and wrote archives there, where neither the app nor sync sees them. Each such archive, under
   * the note's write lock:
   * - a note of that name is in the linked folder with the same content: a duplicate, set aside;
   * - a note of that name is there with other content: it moves into the linked folder as a conflict copy beside it;
   * - no note of that name is there: in a vault that never synced on this device it is the only copy and moves in; in
   *   a vault that ever synced it is set aside (`no-twin`): the note may have been deleted in the linked folder, and a
   *   finished delete leaves no trace in the sync state, so moving it in could bring a deleted note back everywhere.
   * "Set aside" is `.fanotes/linked-leftovers/<time>/<path>`: local, never synced, never offered as a backup to
   * restore and never deleted automatically. Nothing is overwritten and nothing is deleted. An archive that cannot be
   * moved (locked, read-only folder) stays where it is, is reported, and is tried again at the next start; a linked
   * folder that is offline waits. The beta.5 journal item of an archive set aside or turned into a conflict copy is
   * settled, so "convert back" does not restore it over the linked note.
   * Returns `{ moved, conflicts, setAside, failed, waiting }` (logical paths, with where each went).
   */
  const repairLocked = async (root) => {
    const result = { moved: [], conflicts: [], setAside: [], failed: [], waiting: [] }
    const loc = await locatorFor(root)
    const keys = Object.keys(loc.linked).sort()
    const hiddenRoots = keys.filter((key) => !keys.some((other) => other !== key && key.startsWith(`${other}/`)))
    const leftovers = []
    const walk = async (absDir, relDir, depth) => {
      if (depth > 64) return
      let entries
      try { entries = await fsp.readdir(absDir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const relative = `${relDir}/${entry.name}`
        if (entry.isDirectory()) await walk(path.join(absDir, entry.name), relative, depth + 1)
        else if (entry.isFile() && layout.isFanotePath(relative)) leftovers.push({ relative, absolute: path.join(absDir, entry.name) })
      }
    }
    for (const key of hiddenRoots) {
      const hidden = abs(root, key)
      const info = await fsp.lstat(hidden).catch(() => null)
      if (!info || !info.isDirectory() || info.isSymbolicLink()) continue
      await walk(hidden, key, 0)
    }
    if (!leftovers.length) return result
    const journal = await loadJournal(root)
    // Null: the vault never synced on this device. An error counts as synced (the safe side: set aside, not moved in).
    const known = cfg.knownSyncPaths ? await Promise.resolve().then(() => cfg.knownSyncPaths(root)).catch(() => new Set()) : null
    const stamp = new Date(cfg.now()).toISOString().replace(/[:.]/gu, '-')
    const noteExtensions = [layout.FANOTE_EXTENSION, '.md', '.markdown', '.famd', '.pdf', '.story']
    const settle = (relative, mark) => {
      for (const item of journal ? journal.items : []) {
        // Only items beta.5 planned from the hidden folder: no `located` mark, every note file in a linked folder.
        if (item.located || fold(item.target) !== fold(relative) || ['reverted', 'superseded', 'excluded'].includes(item.state)) continue
        if (!Object.keys(item.legacy).every((file) => loc.isLinked(file) || file.startsWith(`${INTERNAL}/`))) continue
        item.state = 'superseded'
        Object.assign(item, mark)
        journal.touch()
      }
    }
    const setAside = async (relative, absolute, reason) => {
      const wanted = abs(root, `${LEFTOVERS_ROOT}/${stamp}/${relative}`)
      for (let number = 1; number < 1000; number += 1) {
        const destination = number === 1 ? wanted : `${wanted}.${number}`
        if (await moveExclusive(absolute, destination) !== 'moved') continue
        const stored = path.relative(root, destination).split(path.sep).join('/')
        result.setAside.push({ path: relative, to: stored, reason })
        settle(relative, { linkedLeftover: stored })
        cfg.log('fanote repair: archive from the hidden vault folder set aside', { path: relative, to: stored, reason })
        return
      }
      throw errorOf('no-free-name', `No free name for ${relative}`)
    }
    const moveIn = async (relative, absolute, directory, name) => {
      if (!await writableDir(directory)) throw errorOf('read-only', 'Der verknüpfte Ordner ist schreibgeschützt.')
      return moveExclusive(absolute, path.join(directory, name))
    }
    const repairOne = async ({ relative, absolute }) => {
      const targets = loc.candidates(relative)
      const name = path.posix.basename(relative)
      const stem = name.slice(0, -layout.FANOTE_EXTENSION.length)
      const twinNames = new Set(noteExtensions.map((extension) => fold(`${stem}${extension}`)))
      const twins = []
      for (const target of targets) {
        const directory = path.dirname(target)
        for (const other of await fsp.readdir(directory).catch(() => [])) if (twinNames.has(fold(other))) twins.push({ directory, name: other })
      }
      let leftover
      try { leftover = await contentEntries(absolute) } catch { return setAside(relative, absolute, 'unreadable') }
      const { archive, all } = leftover
      if (twins.length) {
        // The same content as the linked note: a duplicate.
        let same = false
        for (const twin of twins.filter((item) => layout.isFanotePath(item.name))) {
          const other = await contentEntries(path.join(twin.directory, twin.name)).catch(() => null)
          if (other && other.all.size === all.size && [...all].every(([entry, bytes]) => other.all.has(entry) && sameBytes(other.all.get(entry), bytes))) same = true
        }
        if (!same) {
          const mapped = layout.legacyPathsForArchive(name, archive.kind, [...all.keys()], archive.manifest.legacyExtension)
            .filter(({ legacyPath, sharedAsset }) => legacyPath && !sharedAsset && !legacyPath.startsWith(`${INTERNAL}/`))
          for (const directory of new Set(twins.map((twin) => twin.directory))) {
            let all2 = mapped.length > 0
            for (const { entry, legacyPath } of mapped) {
              const file = await fsp.readFile(path.join(directory, ...legacyPath.split('/'))).catch(() => null)
              if (!file || !sameBytes(new Uint8Array(file), all.get(entry))) { all2 = false; break }
            }
            if (all2) same = true
          }
        }
        if (same) return setAside(relative, absolute, 'same')
        // Other content: a conflict copy beside the linked note, never over anything.
        const directory = twins[0].directory
        for (let number = 1; number < 1000; number += 1) {
          const conflict = conflictName(relative, new Date(cfg.now()))
          const candidate = number === 1 ? conflict : conflict.replace(/\.fanote$/u, ` (${number}).fanote`)
          const candidateName = path.posix.basename(candidate)
          let taken = false
          for (const target of targets) if (await exists(path.join(path.dirname(target), candidateName))) taken = true
          if (taken) continue
          if (await moveIn(relative, absolute, directory, candidateName) !== 'moved') continue
          result.conflicts.push({ path: relative, to: candidate })
          settle(relative, { linkedConflict: candidate })
          cfg.log('fanote repair: archive from the hidden vault folder moved in as a conflict copy', { path: relative, to: candidate })
          return
        }
        throw errorOf('no-free-name', `No free name for ${relative}`)
      }
      // No note of that name: the only copy, unless the note was deleted or renamed in the linked folder.
      // A vault that ever synced: a finished delete leaves no trace in the sync state, so the note may have been
      // deleted in the linked folder; moving it in would bring it back on every device. Set aside, never moved in.
      if (known) return setAside(relative, absolute, 'no-twin')
      if (await moveIn(relative, absolute, path.dirname(targets[0]), name) !== 'moved') return setAside(relative, absolute, 'appeared')
      result.moved.push({ path: relative, to: relative })
      cfg.log('fanote repair: archive moved into its linked folder', { path: relative })
    }
    for (const leftover of leftovers.sort((a, b) => (a.relative < b.relative ? -1 : 1))) {
      if (loc.offlineUnder(leftover.relative)) { result.waiting.push(leftover.relative); continue }
      try {
        await cfg.withNoteLock([leftover.relative], () => repairOne(leftover))
      } catch (error) {
        result.failed.push({ path: leftover.relative, error: String(error?.message || error) })
        cfg.log('fanote repair: archive left where it is, tried again at the next start', { path: leftover.relative, error: String(error?.message || error) })
      }
    }
    // A set-aside that failed leaves no empty folders behind (the next start tries again from the same state).
    await pruneEmptyDirs(abs(root, `${LEFTOVERS_ROOT}/${stamp}`))
    if (journal?.dirty) await journal.flush()
    if (result.moved.length || result.conflicts.length || result.setAside.length || result.failed.length) {
      await Promise.resolve().then(() => cfg.onLinkedRepair?.(root, result)).catch(() => {})
    }
    return result
  }

  /** The repair inside a run: a failure is logged and never stops the conversion or the undo. */
  const repairQuietly = (root) => repairLocked(root).catch((error) => {
    cfg.log('fanote repair failed', { error: String(error?.message || error) })
    return null
  })

  /** The repair on its own (at vault start, before any conversion). Does nothing while a run holds the vault. */
  const repairLinkedLeftovers = async (root) => {
    if (running.has(root)) return { moved: [], conflicts: [], setAside: [], failed: [], waiting: [], busy: true }
    running.add(root)
    locators.delete(root)
    try {
      return await repairLocked(root)
    } finally {
      running.delete(root)
    }
  }

  const physicalPath = (root, relative) => at(root, relative)

  return { physicalPath, repairLinkedLeftovers, listArchives, runBatch, convertVault, convertStragglers, status, exportLegacy, revertVault, listBackups, deleteBackup, prepare, preflight, removedByConversion }
}

// ── IPC ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const CONVERT_CHANNELS = Object.freeze({
  status: 'fanotes:fanote-convert-status',
  batch: 'fanotes:fanote-convert-batch',
  stragglers: 'fanotes:fanote-convert-stragglers',
  revert: 'fanotes:fanote-convert-revert',
  backups: 'fanotes:fanote-convert-backups',
  deleteBackup: 'fanotes:fanote-convert-delete-backup',
  exportLegacy: 'fanotes:fanote-convert-export',
  preflight: 'fanotes:fanote-convert-preflight',
  removed: 'fanotes:fanote-convert-removed',
  archives: 'fanotes:fanote-convert-archives',
  policy: 'fanotes:fanote-new-note-policy',
})

/**
 * Whether a new note may be created as an archive (review 2, H1), per vault: the renderer's controller sets it (the
 * flag on, and a vault that never synced or an account that is `converted`). Until it did, and under a shared root or
 * "Mit mir geteilt/", new notes are legacy files: an archive there would wait unsynced or go out through a share.
 */
const newNotePolicies = new Map()
const newNoteAsArchive = (vaultRoot, parentRelative) => {
  const policy = newNotePolicies.get(path.resolve(String(vaultRoot)))
  return policyAllows(policy, parentRelative)
}

/**
 * The same, but a renderer that has not told the policy yet (the first seconds of a session) or could not find out
 * (offline, signed out) does not make new notes legacy files: the vault's own journal knows that a conversion finished
 * here and was not undone. Every legacy file created there is a leftover the next straggler pass has to convert.
 */
const newNoteAsArchiveFor = async (vaultRoot, parentRelative) => {
  const key = path.resolve(String(vaultRoot))
  let policy = newNotePolicies.get(key)
  if (!policy) {
    const data = await readJson(abs(key, JOURNAL_PATH)).catch(() => null)
    const run = data && data.v === 1 && data.migrations ? data.migrations[data.id] : null
    const revertOpen = data && data.migrations ? Object.values(data.migrations).some((item) => item?.revertStartedAt && !item.revertedAt) : false
    if (run?.finishedAt && !run.revertedAt && !revertOpen) policy = { archives: true, excluded: [] }
  }
  return policyAllows(policy, parentRelative)
}

const policyAllows = (policy, parentRelative) => {
  if (!policy?.archives) return false
  const parent = String(parentRelative || '').replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
  const under = (rootPath) => parent === rootPath || parent.startsWith(`${rootPath}/`)
  if (under(SHARED_INBOX)) return false
  return !policy.excluded.some((rootPath) => rootPath && under(rootPath))
}

/** Run options from the renderer: shared roots to leave alone, the server's per-file limit, a user-started run. */
const runOptions = (options) => ({
  exclude: Array.isArray(options?.exclude) ? options.exclude.filter((value) => typeof value === 'string' && value.length <= 1024).slice(0, 10_000) : [],
  maxArchiveBytes: Number.isFinite(Number(options?.maxArchiveBytes)) && Number(options.maxArchiveBytes) > 0 ? Math.floor(Number(options.maxArchiveBytes)) : 0,
  explicit: options?.explicit === true,
})

/** IPC errors lose their `code`; the renderer gets `{ error: { code, message, ... } }` instead of a rejection. */
const wrapIpc = async (operation) => {
  try {
    return await operation()
  } catch (error) {
    return { error: { code: error?.code || 'failed', message: String(error?.message || error), needed: error?.needed, free: error?.free } }
  }
}

/**
 * Registers the conversion IPC. `host`:
 *   vaultRoot()            -> absolute vault path (throws when none)
 *   isEnabled()            -> the feature flag (setting or FANOTES_FANOTE_FORMAT=1); conversion refuses while off
 *   chooseDirectory()      -> absolute folder or null (the "Im alten Format exportieren" dialog)
 *   converter or the createConverter() options (appVersion, deviceName, renderPreview, withNoteLock, isBusy, ...)
 * Undo, backups and per-note export work with the flag off: a user must always be able to get the old files back.
 */
function registerFanoteConversionIpc({ handle, host }) {
  const converter = host.converter || createConverter(host)
  const root = () => host.vaultRoot()
  const enabled = () => Boolean(host.isEnabled())
  handle(CONVERT_CHANNELS.status, () => wrapIpc(async () => ({ enabled: enabled(), ...await converter.status(await root()), backups: await converter.listBackups(await root()) })))
  handle(CONVERT_CHANNELS.batch, (_event, options) => wrapIpc(async () => {
    if (!enabled()) throw errorOf('disabled', 'Das neue Notizformat ist ausgeschaltet.')
    const requested = Number(options?.limit)
    const limit = Number.isFinite(requested) ? Math.max(0, Math.min(200, Math.floor(requested))) : BATCH_SIZE
    return converter.runBatch(await root(), { limit, stragglers: options?.stragglers === true, ...runOptions(options) })
  }))
  handle(CONVERT_CHANNELS.stragglers, (_event, options) => wrapIpc(async () => {
    if (!enabled()) return { skipped: 'disabled', converted: 0, removedPaths: [] }
    return converter.convertStragglers(await root(), runOptions(options))
  }))
  handle(CONVERT_CHANNELS.preflight, (_event, options) => wrapIpc(async () => {
    if (!enabled()) throw errorOf('disabled', 'Das neue Notizformat ist ausgeschaltet.')
    return converter.preflight(await root(), runOptions(options))
  }))
  handle(CONVERT_CHANNELS.removed, (_event, paths) => wrapIpc(async () => ({ paths: await converter.removedByConversion(await root(), Array.isArray(paths) ? paths.slice(0, 10_000) : []) })))
  handle(CONVERT_CHANNELS.revert, (_event, migrationId, options) => wrapIpc(async () => converter.revertVault(await root(), typeof migrationId === 'string' && migrationId ? migrationId : null, { allArchives: options?.allArchives === true })))
  handle(CONVERT_CHANNELS.archives, () => wrapIpc(async () => converter.listArchives(await root())))
  handle(CONVERT_CHANNELS.policy, (_event, policy) => wrapIpc(async () => {
    // "unknown": the renderer could not ask the server (offline, signed out). The last known policy stays.
    if (policy?.unknown === true) return { ok: true, kept: true }
    const excluded = Array.isArray(policy?.excluded) ? policy.excluded.filter((value) => typeof value === 'string' && value.length <= 1024).map((value) => value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')).slice(0, 10_000) : []
    newNotePolicies.set(path.resolve(await root()), { archives: policy?.archives === true, excluded })
    return { ok: true }
  }))
  handle(CONVERT_CHANNELS.backups, () => wrapIpc(async () => converter.listBackups(await root())))
  handle(CONVERT_CHANNELS.deleteBackup, (_event, id) => wrapIpc(async () => converter.deleteBackup(await root(), id)))
  handle(CONVERT_CHANNELS.exportLegacy, (_event, archivePath) => wrapIpc(async () => {
    const vault = await root()
    const normalized = path.posix.normalize(String(archivePath || '').replace(/\\/gu, '/'))
    if (!layout.isFanotePath(normalized) || normalized.startsWith('../') || normalized.startsWith('/') || normalized.split('/').includes('..')) throw errorOf('bad-path', 'Ungültiger Notizpfad.')
    const directory = await host.chooseDirectory()
    if (!directory) return { canceled: true }
    return converter.exportLegacy(await converter.physicalPath(vault, normalized), directory)
  }))
  return converter
}

module.exports = {
  ALIASES_PATH,
  CONVERT_CHANNELS,
  registerFanoteConversionIpc,
  BACKUP_ROOT,
  BATCH_SIZE,
  JOURNAL_PATH,
  LEFTOVERS_ROOT,
  createConverter,
  createLocator,
  moveExclusive,
  newNoteAsArchive,
  newNoteAsArchiveFor,
  scanVault,
}
