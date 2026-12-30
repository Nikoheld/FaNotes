'use strict'

// Conversion of a vault to .fanote and back (docs/FANOTE_FORMAT.md section 11). Plain Node, no Electron: everything
// the app has to provide (preview rendering, note locks, busy notes, sync between batches, free space) is injected.
//
// Safety rules (owner, absolute): never lose a note or ink. Every legacy file is backed up (a verified copy)
// before anything is removed; a legacy file is removed only after the archive was written, read back from disk and
// every entry compared with the SHA-256 of the legacy file; the journal (`.fanotes/fanote-migration.json`) makes the
// run resumable after a kill at any point, and an existing archive whose entries equal the legacy bytes is accepted
// as written, so a re-run changes nothing.
//
// Files (all local, never synced, except the alias map):
//   .fanotes/fanote-migration.json        journal (this device only)
//   .fanotes/fanote-aliases.json          { v: 1, aliases } old path -> archive (synced; fanote-aliases.cjs)
//   .fanotes/legacy-backup/<id>/<path>    every legacy file that was removed or moved into an archive

const { changedName, hiddenEntry, windowsName } = require('./windowsNames.mjs')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { makeFolders } = require('./folder-guard.cjs')
const store = require('./fanote-store.cjs')
const layout = require('./fanote-layout.cjs')
const { containsHandwriting } = require('./fanote-companion.cjs')
const { fileMark } = require('./share-source.cjs')
const { ALIASES_PATH, UNREADABLE, assertReadable, catchUp, claimAlias, dropAliases, isConflictCopy } = require('./fanote-aliases.cjs')
// Everything that finds, reads and moves old-format files is shared with the importer, which stays when this file goes.
const {
  BACKUP_INFO, BACKUP_ROOT, INTERNAL, JOURNAL_PATH, LINK_FALLBACK, MAIN_EXTENSIONS, SHARED_INBOX,
  abs, UNCLEAR, archivesNamed, arrivedFile, claimsInk, companionOwnerOf, createLocator, createSecondListing, errorOf, exists, famdMirrorsMarkdown, fold, folderIdOf, giveUpUndo, hasTypedText, hashFileStreaming, idOfFile, ifDamaged, importDetails, indexById, insideDir, isFileError,
  listDirFiles, markerIds, missingWhat, moveExclusive, newMigrationId, normalizePrefixes, pruneEmptyDirs, readJson, scanVault, sha256,
  sidePagesOf, sleepTick, splitStem, statIfThere, statOf, storyFiles, temporaryBeside, textArchiveOf, underPrefix, unlessMissing, vaultsInUse, waitsForPdf, withArriving, worksheetsOfFamd, writableDir, writeJsonAtomic,
  listCopiesOf,
} = require('./fanote-import.cjs')

const { core } = store
/** In the backup folder of a run: the archives it wrote, one line before and one after each (see `wroteItself`). */
const WRITTEN_LOG = '.written.jsonl'
const VAULT_AWAY = 'vault-away'
const VAULT_AWAY_TEXT = 'Der Vault ist gerade nicht da. Das Laufwerk verbinden und es noch einmal versuchen.'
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
/** The entry whose file gives a note its path (of a project: the folder it is in). */
const MAIN_ENTRY = { markdown: layout.ENTRY.noteMd, famd: layout.ENTRY.noteFamd, pdf: layout.ENTRY.documentPdf, story: core.ENTRY_STORY_JSON }

/** `(dir, stem)` -> whether the PDF of this name is an archive already: by the journal (also of imports), or by the name of one. */
const pdfConverted = (journal, loc, archives = null) => async (dir, stem, isThere = () => true) => (journal?.items ?? []).some((item) => item.kind === 'pdf' && isThere(item.target)
  && !['reverted', 'superseded', 'excluded'].includes(item.state) && splitStem(item.mainPath).dir === dir && splitStem(item.mainPath).stem === stem)
  || (await archivesNamed(loc, dir, stem, 'pdf', archives)).length > 0

/**
 * The old files of an item that are its own in the vault: not the ones it takes from the backup (`fromBackup`), whose place another
 * note's file has by now. `back`: where such a file is in the vault again (`giveBackOwn`): at its place, or beside it under a name of its own.
 */
const holdsFile = (item, relative) => item.legacy[relative] !== undefined && (item.fromBackup?.[relative] === undefined || item.back?.[relative] === relative)
const filesOf = (item) => Object.keys(item.legacy).filter((relative) => holdsFile(item, relative))
/** Whether a trimmed line has a letter or a digit behind its list mark: `- [ ]`, `1.` and `---` are in any two notes. */
const saysSomething = (line) => /[\p{L}\p{N}]/u.test(line.replace(/^(?:[-*+]|\d+[.)])(?:\s+|$)(?:\[[ xX]\](?:\s+|$))?/u, ''))
/** The handwriting and the side pages of `item`, the files that nobody misses by looking at the note. */
const drawnOf = (item) => [layout.ENTRY.noteFamd, layout.ENTRY.sidePages].map((entry) => item.entries[entry]).filter(Boolean)
/** The names for what cannot go back to its place: handwriting becomes a page, side pages stay with the internal files. */
const OWN_PAGE = 'Handschrift'
const OWN_SIDE = 'andere Fassung'

/**
 * The families of the vault (11.3 step 2), without hashes or targets yet. `claimed` = legacy paths that already
 * belong to a journal item and are not planned again. `skipped`: notes with a file the drive could not read now. What
 * belongs together is not known then, so all files of that name stay as they are until a later run. `loose`: handwriting
 * that is left to the importer (11.6), which takes it in after the conversion or lists it as unclear. `journal`: null
 * before the first run.
 */
const findFamilies = async (root, scan, claimed, loc, journal) => {
  const converted = pdfConverted(journal, loc, scan.archives)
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
  const loose = []
  const sameNames = createSecondListing(scan, loc)
  // Names that differ only in case or Unicode form are one name (11.3): with a PDF, a text and handwriting among them that are not
  // written alike, the importer decides, which knows such names.
  const alike = new Map()
  for (const g of groups.values()) alike.set(fold(`${g.dir}${g.stem}`), [...(alike.get(fold(`${g.dir}${g.stem}`)) ?? []), g])
  const mixed = (list) => list.length > 1 && list.some((g) => g.famd) && list.some((g) => g.pdf) && list.some((g) => g.markdown.length)
  for (const key of [...groups.keys()].sort()) {
    const g = groups.get(key)
    g.markdown.sort((a, b) => (a.extension === '.md' ? -1 : b.extension === '.md' ? 1 : a.extension < b.extension ? -1 : 1))
    const mains = [...g.markdown.map((file) => ({ kind: 'markdown', file })), ...(g.pdf ? [{ kind: 'pdf', file: g.pdf }] : [])]
    const beside = layout.archivePathForStem(g.dir, g.stem)
    const all = [...mains.map((main) => main.file), ...(g.famd ? [g.famd] : []), ...(g.story ? [g.story] : [])]
    let companionOwner = -1
    let summary = null
    let pdfIsArchive = false
    try {
      if (scan.arriving?.has(fold(`${g.dir}${g.stem}`))) throw errorOf('EAGAIN', `${g.dir}${g.stem}: the sync is still bringing a file of this name`)
      const failed = all.find((file) => scan.unreadable.has(file.path))
      if (failed) throw errorOf(scan.unreadable.get(failed.path), `${scan.unreadable.get(failed.path)}: ${failed.path}`)
      let takenIn = false
      if (g.famd) {
        // Also those an item has already: a text that waits for its own conversion keeps its handwriting, and takes it in then.
        const here = MAIN_EXTENSIONS.map((extension) => `${g.dir}${g.stem}${extension}`).filter((relative) => claimed.has(relative) && scan.files.has(relative))
        const order = (relative) => { const at = MAIN_EXTENSIONS.indexOf(splitStem(relative).extension.toLowerCase()); return at < 0 ? MAIN_EXTENSIONS.length : at }
        const paths = [...mains.map((main) => main.file.path), ...here].sort((a, b) => order(a) - order(b))
        const found = await companionOwnerOf(loc, paths, g.famd.path, scan.archives)
        const owner = paths[found]
        companionOwner = found === UNCLEAR ? UNCLEAR : mains.findIndex((main) => main.file.path === owner)
        takenIn = mains.length > 0 && here.includes(owner)
      }
      if (companionOwner === UNCLEAR || mixed(alike.get(fold(`${g.dir}${g.stem}`)))) {
        // A note and a PDF of one name, and nobody can say whose the handwriting is: nothing of the name is converted.
        for (const file of all) skipped.push({ path: file.path, reason: 'same-name' })
        continue
      }
      if (takenIn) loose.push(g.famd)
      if (mains[companionOwner]?.kind === 'markdown' && await waitsForPdf(loc, g.famd.path, g.markdown.map((file) => file.path), { converted: () => converted(g.dir, g.stem) })) {
        companionOwner = -1
        loose.push(g.famd)
      }
      // Without a PDF or an archive that one listing lacked, the handwriting would be that of the text, or a page of its own.
      if (g.famd && !await sameNames(g.dir, g.stem)) throw errorOf('EAGAIN', `${g.famd.path}: the files beside it changed`)
      if (g.famd && !mains.length && scan.archives.has(beside)) {
        summary = await store.peekFanote(await loc.physical(beside))
        if (isFileError({ code: summary.error })) throw errorOf(summary.error, `${summary.error}: ${beside}`)
      }
      // With its archive gone (deleted or renamed), what is left is a page of its own.
      if (g.famd && !mains.length) pdfIsArchive = await converted(g.dir, g.stem, (target) => scan.archives.has(target))
    } catch (error) {
      if (!isFileError(error)) throw error
      for (const file of all) skipped.push({ path: file.path, reason: String(error.message || error) })
      continue
    }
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
    if (g.famd && mains.length === 0) {
      const joins = MAIN_EXTENSIONS.some(claimedHere)
      // Handwriting of a typed note or a PDF that is an archive already: the importer puts it in there (11.6), it is no page of its own.
      if (!joins && (summary?.kind === 'markdown' || pdfIsArchive)) { loose.push(g.famd); continue }
      notes.push({ dir: g.dir, stem: g.stem, kind: 'famd', main: g.famd, famd: null, joins })
    }
  }
  return { notes, skipped, loose }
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
        const info = await statIfThere(abs(root, side))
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
  // Which file it was, for a share dialog that is open now (share-source.cjs). It goes only while it still has the bytes hashed above.
  const mark = note.kind === 'story' ? null : await loc.physical(note.main.path).then(fileMark).catch(() => null)
  const all = [...times.births, ...times.mtimes]
  const mtimes = times.mtimes.length ? times.mtimes : [0]
  const target = layout.archivePathForStem(dir, layout.isListNameOfOther(dir, stem, note.kind, legacyExtension) ? `${stem}${layout.kindSuffix(note.kind)}` : stem)
  return {
    migrationId,
    kind: note.kind,
    mainPath: note.main.path,
    ...(mark ? { mark } : {}),
    desired: target,
    target,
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
    writeFanote: config.writeFanote || core.writeFanote,
    withNoteLock: config.withNoteLock || (async (_paths, operation) => operation()),
    isBusy: config.isBusy || (async () => false),
    onBatch: config.onBatch || (async () => {}),
    shouldStop: config.shouldStop || (() => false),
    freeBytes: config.freeBytes || (async (root) => {
      const info = await fsp.statfs(root)
      return Number(info.bavail) * Number(info.bsize)
    }),
    log: config.log || (() => {}),
    arriving: config.arriving || (() => []),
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
  const running = vaultsInUse
  /** Vault -> the folder it was when its run or undo began. */
  const vaultFolders = new Map()
  /**
   * Of a note in a linked folder on another drive: what is there says nothing about the drive of the vault, which has its
   * side pages and its backup. Throws when that went away since.
   */
  const vaultIsThere = async (root, folder) => {
    if (!insideDir(root, folder) && await folderIdOf(root) !== vaultFolders.get(root)) throw errorOf(VAULT_AWAY, VAULT_AWAY_TEXT)
  }
  /** Vault paths this converter removed in the current call (legacy files, or archives moved into the backup): the
   * renderer marks them deleted for sync before the next cycle (otherwise sync takes them for vanished). */
  let removedNow = new Set()
  /** What the window has open during the current call. */
  let openNow = new Set()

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
      this.queue = this.queue.then(async () => {
        const file = abs(this.root, JOURNAL_PATH)
        this.vaultAway = this.neverAnew && !await exists(file)
        if (this.vaultAway) return
        await writeJsonAtomic(file, JSON.parse(snapshot), { makeFolder: !this.neverAnew }).catch((error) => {
          if (!this.neverAnew || error?.code !== 'ENOENT') throw error
          this.vaultAway = true
        })
      })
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

  // Backup -----------------------------------------------------------------------------------------------------------

  const backupDirOf = (root, id) => abs(root, `${BACKUP_ROOT}/${id}`)

  /**
   * The backup file of one legacy file of an item: `legacy-backup/<run>/[<backupSub>/]<path>`, or the name recorded in
   * `item.backupNames` when that path was taken by other content (the same path backed up twice in one run: a note
   * recreated during the run, or the hidden twin beta.5 backed up under the path of a linked note).
   */
  const backupPathOf = (root, item, relative) => {
    // Of an earlier plan of this note (`keepOwnInk`): `<run>/<path>`.
    if (item.fromBackup?.[relative] !== undefined) return abs(root, `${BACKUP_ROOT}/${item.fromBackup[relative]}`)
    const base = item.backupSub ? path.join(backupDirOf(root, item.migrationId), item.backupSub) : backupDirOf(root, item.migrationId)
    const name = item.backupNames?.[relative] ?? relative
    return path.join(base, ...name.split('/'))
  }

  /** On the disk before the original may go. A copy has the rights of its source, and a read-only file cannot be opened for that. */
  const flushCopy = async (file) => {
    const rights = (await fsp.stat(file)).mode & 0o777
    if (!(rights & 0o200)) await fsp.chmod(file, rights | 0o200)
    const handle = await fsp.open(file, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    if (!(rights & 0o200)) await fsp.chmod(file, rights).catch(() => {})
  }

  /**
   * A verified copy of its own, never a hard link: what a program writes into the old file until it goes (after a kill that
   * can be days) must not reach the backup. Never overwrites an existing backup file, and
   * never takes one with other content for this file's backup: the file then gets its own name, recorded in
   * `item.backupNames` (the caller writes the journal before any legacy file goes). Returns 'present', 'copy', or
   * 'renamed-copy' when it got its own name.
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
    await makeFolders(path.dirname(destination))
    const temporary = `${destination}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
    try {
      // Where the drive can share the blocks of two files, the copy costs nothing.
      await fsp.copyFile(source, temporary, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
      await flushCopy(temporary)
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
    return renamed ? 'renamed-copy' : 'copy'
  }

  const writeBackupInfo = async (root, id, patch) => {
    const file = path.join(backupDirOf(root, id), BACKUP_INFO)
    await makeFolders(path.dirname(file))
    const previous = await readJson(file) || {}
    await writeJsonAtomic(file, { ...previous, id, ...patch })
  }

  // Plan -------------------------------------------------------------------------------------------------------------

  /**
   * `options`: `exclude` (shared roots; `Mit mir geteilt` always), `maxArchiveBytes` (the sync server's per-file
   * limit: a bigger note stays legacy), `explicit` (the user asked: notes that failed before or were converted back
   * are planned again; an automatic run leaves them alone).
   */
  /**
   * Whose handwriting is at its place now is another question: `item`, the new plan of `before`, gets the bytes it was planned
   * with, and the pictures they show, from the backup. The same for side pages.
   */
  const takeOwnInk = async (root, item, before) => {
    item.fromBackup = {}
    // The copies that lie in the vault under another name go once the archive has their content (`dropCopies`).
    const copies = Object.entries({ ...before.giving, ...before.back }).filter(([relative]) => [before.ownInk?.path, before.ownSide?.path].includes(relative))
    if (copies.length) item.giving = Object.fromEntries(copies)
    for (const [entry, own] of [[layout.ENTRY.noteFamd, before.ownInk], [layout.ENTRY.sidePages, before.ownSide]]) {
      if (!own) continue
      const now = item.entries[entry]
      if (now && now !== own.path) { delete item.legacy[now]; delete item.sizes[now] }
      item.fromBackup[own.path] = own.backup
      item.legacy[own.path] = own.sha
      item.sizes[own.path] = own.size
      item.entries[entry] = own.path
    }
    if (before.ownInk) for (const [entry, relative] of Object.entries(before.entries)) {
      if (item.entries[entry] || !(entry.startsWith(layout.ENTRY.pictures) || entry.startsWith(layout.ENTRY.assets))) continue
      const wanted = before.legacy[relative]
      if (await hashFileStreaming(await at(root, relative, item.mainPath)).catch(unlessMissing(null)) !== wanted) {
        const kept = backupPathOf(root, before, relative)
        if (await hashFileStreaming(kept).catch(unlessMissing(null)) !== wanted) continue
        item.fromBackup[relative] = path.relative(abs(root, BACKUP_ROOT), kept).split(path.sep).join('/')
      }
      item.legacy[relative] = wanted
      item.sizes[relative] = before.sizes?.[relative] ?? 0
      item.entries[entry] = relative
      if (before.keep.includes(relative)) item.keep.push(relative)
    }
    item.created = [item.created, before.created].sort()[0]
    item.modified = [item.modified, before.modified].sort()[1]
  }

  /**
   * Whether the main file is still the note `item` was planned for: another document can have the name by now, and gets nothing of
   * it. A PDF: the same bytes. A typed note may have been edited: it claims the handwriting of `item` (11.3), or still has at least
   * half of the lines it was planned with that say something (`saysSomething`). False in doubt: the handwriting becomes a page of
   * its own then.
   */
  const isStill = async (root, item) => {
    const main = await at(root, item.mainPath)
    const planned = item.legacy[item.mainPath]
    if (item.kind !== 'markdown') return await hashFileStreaming(main).catch(unlessMissing(null)) === planned
    const bytes = await fsp.readFile(main).catch(unlessMissing(null))
    if (!bytes) return false
    if (sha256(bytes) === planned) return true
    const now = bytes.toString('utf8')
    const relative = item.entries[layout.ENTRY.noteFamd]
    const kept = item.ownInk ? abs(root, `${BACKUP_ROOT}/${item.ownInk.backup}`) : relative && backupPathOf(root, item, relative)
    const famd = kept ? await fsp.readFile(kept, 'utf8').catch(unlessMissing(null)) : null
    if (famd !== null && claimsInk(famd, now)) return true
    const old = await fsp.readFile(backupPathOf(root, item, item.mainPath)).catch(unlessMissing(null))
    const lines = (text) => text.split(/\r?\n/u).map((line) => line.trim()).filter(saysSomething)
    const wanted = lines(old && sha256(old) === planned ? old.toString('utf8') : '')
    const there = new Set(lines(now))
    return wanted.length > 0 && wanted.filter((line) => there.has(line)).length * 2 >= wanted.length
  }

  /** Another document has the name by now, in doubt too. Not when nothing has it: the handwriting is known as that of `item` then. */
  const isAnother = async (root, item) => await exists(await at(root, item.mainPath)) && !await isStill(root, item)

  /**
   * What the new plan of a note has to take over from its last one (`before`): what `keepOwnInk` found, or, of a note that was
   * given up or left out, what it had from the backup. Of one converted back only while the copy lies there as it was put there.
   * Null when its name has another document by now (`leaveStrangers` ran before).
   */
  const ownOf = async (root, journal, before) => {
    if (before?.state === 'superseded') {
      if (!before.ownInk && !before.ownSide) return null
      if (!await isStill(root, before)) throw errorOf('EAGAIN', `${before.mainPath}: what the earlier note of this name had cannot be put back now`)
      return before
    }
    if (!before?.fromBackup || !['failed', 'excluded', 'reverted'].includes(before.state) || !await isStill(root, before)) return null
    const own = {}
    for (const [name, entry] of [['ownInk', layout.ENTRY.noteFamd], ['ownSide', layout.ENTRY.sidePages]]) {
      const relative = before.entries[entry]
      if (!relative || holdsFile(before, relative)) continue
      const sha = before.legacy[relative]
      // The user may have deleted that backup: the copy in the vault stays a page of its own then.
      if (await hashFileStreaming(backupPathOf(root, before, relative)).catch(unlessMissing(null)) !== sha) {
        // It waited there because its folder was read-only: it was never put into the vault.
        if (before.state === 'excluded' && before.back?.[relative] === undefined && !before.lost?.[relative]) { nowLost(root, before, relative); journal.touch() }
        continue
      }
      if (before.state === 'reverted' && !await isCopy(root, before, before.back?.[relative], sha)) continue
      own[name] = { path: relative, sha, size: before.sizes?.[relative] ?? 0, backup: before.fromBackup[relative] }
    }
    return own.ownInk || own.ownSide ? { ...before, ...own } : null
  }
  const isCopy = async (root, item, place, sha) => Boolean(place) && await hashFileStreaming(await at(root, place, item.mainPath)).catch(unlessMissing(null)) === sha

  /** The last item of every note. */
  const lastItems = (journal) => [...new Map((journal?.items ?? []).map((item) => [item.mainPath, item])).values()]

  /**
   * Notes that wait to be planned again and whose name has another document by now: what they have from the backup only becomes a page
   * (or side pages) of its own beside it, and the settings say so (`left`). Before the vault is read, so that it is planned at once.
   */
  const leaveStrangers = async (root, journal) => {
    for (const item of lastItems(journal)) {
      if (item.left || !(item.ownInk || item.ownSide || item.fromBackup) || !['failed', 'excluded', 'reverted', 'superseded'].includes(item.state)) continue
      try {
        if ((await locatorFor(root)).offlineUnder(item.mainPath) || !await exists(path.dirname(await at(root, item.mainPath))) || await isStill(root, item)) continue
        // Put back at its old place, where nobody touched it since: it would go into the other document, and moves on. `giving`: noted
        // by a run that was killed before the move.
        const strays = []
        const underway = drawnOf(item).some((relative) => item.giving?.[relative] === relative)
        for (const relative of drawnOf(item)) {
          if ((item.back?.[relative] ?? item.giving?.[relative]) === relative && await exists(await at(root, item.mainPath)) && await isCopy(root, item, relative, item.legacy[relative])) strays.push(relative)
        }
        for (const relative of strays) { item.giving = { ...item.giving, [relative]: relative }; delete item.back?.[relative] }
        if (strays.length) await journal.flush()
        // Written back by the undo, or in an archive that was verified: not in the backup only.
        if (strays.length || underway || (item.state !== 'reverted' && !(item.state === 'failed' && item.failedAt === 'verified'))) await giveBackOwn(root, journal, item)
        item.left = true
        journal.touch()
      } catch (error) {
        if (!isFileError(error)) throw error
        cfg.log('fanote conversion: what an earlier note of a name had cannot be put back now', { path: item.mainPath, error: String(error.message || error) })
      }
    }
    if (journal?.dirty) await journal.flush()
  }

  const planItems = async (root, journal, migrationId, naming, claimed, options = {}) => {
    await leaveStrangers(root, journal)
    const loc = await locatorFor(root)
    const scan = await scanVault(root, loc)
    if (scan.duplicates.length) cfg.log('fanote conversion: a name exists in two locations of a linked folder; the first location is used', { paths: scan.duplicates.slice(0, 50) })
    const exclude = normalizePrefixes(options.exclude)
    const { notes: found, skipped: unread } = await findFamilies(root, withArriving(scan, cfg.arriving(root)), claimed, loc, journal)
    const skipped = unread.filter(({ path: relative }) => !underPrefix(relative, exclude))
    if (skipped.length) cfg.log('fanote conversion: notes with a file that cannot be read now wait', { paths: skipped.map((item) => item.path).slice(0, 50) })
    const notes = []
    for (const note of found) {
      if (note.joins) continue
      if (underPrefix(note.main.path, exclude) || (note.famd && underPrefix(note.famd.path, exclude))) continue
      // A linked folder FaNotes cannot write to (a read-only share or drive) is left as it is, before any backup.
      let canWrite = false
      try { canWrite = await writableFor(root, note.main.path) } catch (error) {
        if (!isFileError(error)) throw error
        skipped.push({ path: note.main.path, reason: String(error.message || error) })
        continue
      }
      if (!canWrite) { skipped.push({ path: note.main.path, reason: 'read-only' }); continue }
      notes.push(note)
    }
    const readOnly = skipped.filter((item) => item.reason === 'read-only')
    if (readOnly.length) cfg.log('fanote conversion: notes in a read-only linked folder stay in the old format', { paths: readOnly.map((item) => item.path).slice(0, 50) })
    const worksheets = indexById(await listDirFiles(root, `${INTERNAL}/worksheets`))
    const assets = indexById(await listDirFiles(root, `${INTERNAL}/assets`))
    // Names that exist on disk are decided when the note is written (equal content is re-adopted), not here.
    const taken = new Set()
    for (const item of journal ? journal.items : []) if (item.state !== 'reverted') taken.add(fold(item.target))
    const items = []
    /** Copies of handwriting that its note takes in again (`dropCopies`): no pages of their own while the note is there and nobody changed them. */
    const copies = new Set()
    for (const last of lastItems(journal)) {
      const relative = last.entries[layout.ENTRY.noteFamd]
      const place = last.back?.[relative] ?? last.giving?.[relative]
      if (!place || place === relative || !scan.files.has(last.mainPath) || last.state === 'removed' || last.left || (last.state === 'superseded' && !last.ownInk)) continue
      // Not known now: it waits like its note.
      if (await isCopy(root, last, place, last.legacy[relative]).catch((error) => { if (!isFileError(error)) throw error; return true })) copies.add(place)
    }
    for (const note of notes) {
      let item
      if (note.kind === 'famd' && copies.has(note.main.path)) continue
      try {
        const own = await ownOf(root, journal, journal?.items.findLast((other) => other.mainPath === note.main.path)) ?? {}
        item = await buildItem(root, own.ownInk ? { ...note, famd: null } : note, { worksheets, assets }, migrationId, loc)
        if (own.ownInk || own.ownSide) await takeOwnInk(root, item, own)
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
      const sameAs = (other) => [other, other.revertedAs].some((note) => note?.mainPath === item.mainPath
        && Object.keys(item.legacy).length === Object.keys(note.legacy).length && Object.entries(item.legacy).every(([relative, hash]) => note.legacy[relative] === hash))
      if (!options.explicit && journal && journal.items.some((other) => (other.state === 'reverted' || (other.state === 'failed' && (other.attempts || 0) >= MAX_ATTEMPTS)) && sameAs(other))) {
        skipped.push({ path: note.main.path, reason: 'held' })
        continue
      }
      // Converted twice in this run, and the same files are there once more: something puts them back, or they cannot be deleted.
      const before = journal?.items.findLast((other) => other.mainPath === item.mainPath)
      if (before?.state === 'removed' && before.adopted && before.migrationId === migrationId && sameAs(before)) {
        cfg.log('fanote conversion: a converted note is there again after every delete; it waits for the next start', { path: item.mainPath })
        skipped.push({ path: note.main.path, reason: 'again' })
        continue
      }
      // The very files the undo wrote: the note keeps its identity (`created`), by which a paused share knows it again. The file and
      // what is in it, of every file of the note: a program that writes in place puts another note into the same file. The archive gets
      // exactly these bytes (loadBytes, and step 4 of convertLocked); a file that changes until then is planned again here.
      const undone = (journal?.items ?? []).filter((other) => other.state === 'reverted' && other.mainPath === item.mainPath && other.undone)
      if (undone.length) {
        const mark = await loc.physical(item.mainPath).then(fileMark).catch(() => null)
        const hashes = Object.entries(item.legacy)
        const isWhole = ({ files = {} }) => Object.keys(files).length === hashes.length && hashes.every(([relative, hash]) => files[relative] === hash)
        item.created = undone.findLast((other) => other.undone.mark === mark && isWhole(other.undone))?.undone.created ?? item.created
      }
      if (await listWaits(root, item, options.listCopies)) { skipped.push({ path: note.main.path, reason: 'list-waits' }); continue }
      // Two families of one stem (X.md and X.pdf): the first keeps X.fanote, the others get a numbered name now.
      // A name that exists on disk is decided at write time (equal content is accepted, anything else is renamed).
      const planned = items.some((other) => fold(other.target) === fold(item.target))
      if (planned) {
        item.target = freeNumberedName(item.desired, taken, items)
      }
      items.push(item)
    }
    if (journal?.dirty) await journal.flush()
    return { items, skipped }
  }

  /**
   * The task list or the calendar as an old file beside an archive of its name: the renderer puts its entries into the
   * archive (looseLists.ts), a copy of its own is a list nobody opens. It becomes one only when the renderer found that
   * exactly these bytes cannot be united: `listCopies`, path -> SHA-256. The archive with the same bytes is no copy.
   */
  const listWaits = async (root, item, listCopies) => {
    if (!layout.isListFile(item.mainPath) || listCopies?.[item.mainPath] === item.legacy[item.mainPath]) return false
    const archive = await at(root, layout.archivePathForStem('', layout.stemOf(item.mainPath)))
    return await exists(archive) && !await entriesMatch(archive, item)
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
    // The backup is a copy. That of a file in a linked folder on another drive stays an extra one on this drive; else the
    // original goes right after its copy, and there are never more extra bytes than those of one note.
    let copied = 0
    let largest = 0
    for (const item of items) {
      let ofItem = 0
      for (const relative of Object.keys(item.legacy)) {
        const physical = await at(root, relative)
        const info = await fsp.lstat(physical).catch(() => null)
        if (info) {
          bytes += info.size
          if (!insideDir(root, physical)) copied += info.size
          else ofItem += info.size
        }
      }
      largest = Math.max(largest, ofItem)
    }
    const needed = Math.ceil(bytes * (SPACE_FACTOR + (hardLinks ? 0 : 1)) + (hardLinks ? copied + largest : 0))
    const free = await cfg.freeBytes(root)
    if (free < needed) throw errorOf('no-space', 'Zu wenig freier Speicher für die Umwandlung.', { needed, free })
    return { needed, free, bytes }
  }

  const hardLinksWork = async (root) => {
    const dir = abs(root, `${BACKUP_ROOT}`)
    await makeFolders(dir)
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
  const prepare = async (root, { stragglers = false, exclude = [], maxArchiveBytes = 0, explicit = false, listCopies = {} } = {}) => {
    const journal = await loadJournal(root)
    if (explicit && journal && giveUpUndo(journal.data, cfg.now())) await journal.flush()
    const prefixes = normalizePrefixes(exclude)
    await finishFailed(root, journal, prefixes)
    if (migrationOpen(journal)) {
      for (const item of journal.items) {
        if (item.migrationId !== journal.data.id) continue
        // A note under a share created since the plan stays legacy (nothing was written for it yet).
        if (item.state === 'planned' && underPrefix(item.mainPath, prefixes)) {
          // Not possible now: it stays planned, and the next run looks again.
          if (await givenBack(root, journal, item)) item.state = 'excluded'
          continue
        }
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
    const { items, skipped } = await planItems(root, journal, migrationId, naming, new Set(journal?.held), { exclude, maxArchiveBytes, explicit, listCopies })
    if (!items.length) return { journal, resumed: false, skipped, created: false, empty: true }
    // Only notes of linked folders are left to plan while the vault is away: they would lose their side pages in it.
    for (const folder of new Set(await Promise.all(items.map(async (item) => path.dirname(await at(root, item.mainPath)))))) await vaultIsThere(root, folder)
    if (!journal && await onlyMountPoint(root)) throw errorOf(VAULT_AWAY, VAULT_AWAY_TEXT)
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
    return { journal: fresh, resumed: false, skipped, created: true }
  }

  // Per note ---------------------------------------------------------------------------------------------------------

  /** The copies of what a note has from the backup, beside it under names of their own (`dropCopies`). */
  const copiesOf = (item) => Object.entries({ ...item.giving, ...item.back }).filter(([relative]) => !holdsFile(item, relative))
  /** The note and its `.famd`, also one that was not there when the note was planned, and the copies that go with it. */
  const lockPathsOf = (item) => {
    const planned = item.entries[layout.ENTRY.noteFamd]
    const { dir, stem } = splitStem(item.mainPath)
    return [...new Set([item.mainPath, ...(planned ? [planned] : item.kind === 'story' ? [] : [`${dir}${stem}.famd`]), ...copiesOf(item).map(([, place]) => place)])]
  }
  /** Saved moments ago, side pages included, or a copy that would go is open in the window. */
  const isBusy = async (item) => {
    if (copiesOf(item).some(([, place]) => openNow.has(fold(place)))) return true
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
    const has = async (relative) => (await statIfThere(await loc.physical(relative, item.mainPath)))?.isFile() === true
    const claimedBy = (relative) => journal.items.find((other) => other !== item && !FINAL_STATES.has(other.state) && holdsFile(other, relative))
    const mayTake = (famd) => { const claim = claimedBy(famd); return !claim || plannedPage(claim, item) }
    const readAs = (relative) => journal.items.some((other) => !FINAL_STATES.has(other.state) && filesOf(other).some((file) => fold(file) === fold(relative)))
    const { dir, stem } = splitStem(item.mainPath)
    // The pictures of handwriting that is another note's by now are not looked for.
    const entries = Object.fromEntries(Object.entries(item.entries).filter(([, relative]) => item.fromBackup?.[relative] === undefined))
    return arrivedFile({ root, loc, kind: item.kind, mainPath: item.mainPath, entries, converted: () => pdfConverted(journal, loc)(dir, stem), known, has, readAs, mayTake })
  }

  /**
   * Before a note is planned again: the files a killed or interrupted run removed already come back from the backup.
   * Without them only what is new would be planned, as a note of its own without its PDF or text. Handwriting and side pages do not
   * come back beside another document that has the name by now: `giveBackOwn` makes pages of their own of them.
   */
  const putBackRemoved = async (root, item) => {
    let another = null
    for (const relative of filesOf(item)) {
      if (item.keep.includes(relative)) continue
      const target = await at(root, relative, item.mainPath)
      const backup = backupPathOf(root, item, relative)
      if (await exists(target) || !await exists(backup) || await hashFileStreaming(backup) !== item.legacy[relative]) continue
      const own = { [layout.ENTRY.noteFamd]: 'ownInk', [layout.ENTRY.sidePages]: 'ownSide' }[Object.keys(item.entries).find((entry) => item.entries[entry] === relative)]
      if (own && (another ??= await isAnother(root, item))) {
        const kept = path.relative(abs(root, BACKUP_ROOT), backup).split(path.sep).join('/')
        item[own] ??= { path: relative, sha: item.legacy[relative], size: item.sizes?.[relative] ?? 0, backup: kept }
        item.fromBackup = { ...item.fromBackup, [relative]: kept }
        continue
      }
      if (await copyBack(backup, target)) removedNow.delete(relative)
    }
  }
  /** False when somebody else has the name by now. */
  const copyBack = async (backup, target) => {
    await makeFolders(path.dirname(target))
    const temporary = temporaryBeside(target)
    try {
      // A copy, never a link: what is written into the file later must not reach the backup.
      await fsp.copyFile(backup, temporary, fs.constants.COPYFILE_EXCL)
      const info = await fsp.stat(backup)
      await fsp.utimes(temporary, info.atime, info.mtime).catch(() => {})
      return await moveExclusive(temporary, target) === 'moved'
    } finally {
      await fsp.rm(temporary, { force: true }).catch(() => {})
    }
  }

  /** Whether the handwriting `bytes` of `item` would be taken for its own at its old place, and not for that of a PDF or a text of the name. */
  const knownAsOwn = async (root, journal, item, bytes) => {
    const text = bytes.toString('utf8')
    if (item.kind === 'pdf') return !hasTypedText(text)
    if (claimsInk(text, await fsp.readFile(await at(root, item.mainPath), 'utf8').catch(unlessMissing('')))) return true
    const { dir, stem } = splitStem(item.mainPath)
    return !await exists(await at(root, `${dir}${stem}.pdf`, item.mainPath)) && !await pdfConverted(journal, await locatorFor(root))(dir, stem)
  }
  /** The names a file of `item` can get in the vault, the best one first. Beside `another` document of the name: only names of its own. */
  const placesFor = async function* (root, journal, item, relative, bytes, another) {
    const ink = relative === item.entries[layout.ENTRY.noteFamd]
    const picture = !ink && relative !== item.entries[layout.ENTRY.sidePages]
    if (picture || (!another && (!ink || await knownAsOwn(root, journal, item, bytes)))) yield relative
    if (picture) return // it is found by its name only
    const { dir, stem } = splitStem(item.mainPath)
    const folder = ink ? dir : `${layout.PDF_SIDE_PREFIX}${dir}`
    // Room for the label, also for the name of the archive it becomes.
    const labelled = (number) => changedName(stem, (whole) => {
      let short = whole
      while (Buffer.byteLength(whole === stem ? short : windowsName(short)) > 200) short = [...short].slice(0, -1).join('')
      return `${short} (${ink ? OWN_PAGE : OWN_SIDE}${number === 1 ? '' : ` ${number}`})`
    })
    for (let number = 1; number < 1000; number += 1) {
      const name = `${folder}${labelled(number)}`
      const taken = ink ? [...MAIN_EXTENSIONS, layout.FANOTE_EXTENSION].map((extension) => `${name}${extension}`) : []
      let free = true
      for (const other of taken) if (await exists(await at(root, other, item.mainPath))) free = false
      if (free) yield ink ? `${name}.famd` : `${name}.pdf.famd`
    }
  }
  /** The name of its own that has exactly the file `relative` of `item`, null when none has: they are given out one after the other. */
  const ownNameOf = async (root, journal, item, relative) => {
    for await (const place of placesFor(root, journal, item, relative, null, true)) {
      if (await isCopy(root, item, place, item.legacy[relative])) return place
      if (!await exists(await at(root, place, item.mainPath))) return null
    }
    return null
  }

  /**
   * Handwriting or side pages of `item` that were in the backup only, and are not there any more, or damaged: the note goes on without
   * them, and the settings say what is missing and where it was (`status`). The caller writes the journal.
   */
  const nowLost = (root, item, relative) => {
    if (!drawnOf(item).includes(relative)) return
    item.lost = { ...item.lost, [relative]: path.relative(abs(root, BACKUP_ROOT), backupPathOf(root, item, relative)).split(path.sep).join('/') }
  }

  /**
   * A note that is not converted after all: what it has from the backup only (`fromBackup`) goes back into the vault, to its place, or
   * under a name of its own when another file is there. Nothing is written over. The journal has the name before the file is there: after a
   * kill it is known whose copy that is. What was put there once is the user's and is never put there again.
   */
  const giveBackOwn = async (root, journal, item) => {
    // Found for a new plan that is not made.
    for (const own of [item.ownInk, item.ownSide]) if (own) item.fromBackup = { ...item.fromBackup, [own.path]: own.backup }
    delete item.ownInk
    delete item.ownSide
    const waiting = Object.keys(item.fromBackup ?? {}).filter((relative) => item.back?.[relative] === undefined)
    const another = waiting.length > 0 && await isAnother(root, item)
    for (const relative of waiting) {
      const sha = item.legacy[relative]
      const backup = backupPathOf(root, item, relative)
      const found = async (file) => { const data = await fsp.readFile(file).catch(unlessMissing(null)); return data && sha256(data) === sha ? data : null }
      const kept = await found(backup)
      // Killed after it was put there: that copy is it. Without a backup, or beside another document, so is the very file at its old place.
      const begun = item.giving?.[relative] ?? (another || !kept ? relative : null)
      const copy = begun && await found(await at(root, begun, item.mainPath))
      const lies = Boolean(copy)
      const bytes = kept ?? copy
      if (!bytes) {
        // Killed right after it moved on: it is at the first name of its own.
        const moved = item.giving?.[relative] === relative ? await ownNameOf(root, journal, item, relative) : null
        if (moved) { item.back = { ...item.back, [relative]: moved }; continue }
        cfg.log('fanote conversion: a file of a note is not in its backup any more', { path: item.mainPath, file: relative })
        nowLost(root, item, relative)
        continue
      }
      delete item.lost?.[relative]
      // At its old place, and the name got another document since: that copy moves on.
      const strays = lies && another && begun === relative && drawnOf(item).includes(relative)
      if (lies && !strays) { item.back = { ...item.back, [relative]: begun }; continue }
      for await (const place of placesFor(root, journal, item, relative, bytes, another)) {
        const target = await at(root, place, item.mainPath)
        if (await exists(target) && !await isCopy(root, item, place, sha)) continue
        // In one step, and the journal keeps the old place until then: a kill leaves it at one of the two.
        if (strays) {
          const from = await at(root, begun, item.mainPath)
          await makeFolders(path.dirname(target))
          // There already: killed in the middle of the move, both names have the same bytes.
          if (!await exists(target)) { if (await moveExclusive(from, target) !== 'moved') continue } else if (sha256(fs.readFileSync(from)) === sha) fs.unlinkSync(from)
          removedNow.add(begun)
        }
        if (!strays && item.giving?.[relative] !== place) {
          item.giving = { ...item.giving, [relative]: place }
          await journal.flush()
        }
        if (!await exists(target) && !await copyBack(backup, target)) continue
        removedNow.delete(place)
        item.back = { ...item.back, [relative]: place }
        journal.touch()
        break
      }
    }
    delete item.giving
  }
  const givenBack = async (root, journal, item) => {
    try { await giveBackOwn(root, journal, item); return true } catch (error) {
      if (!isFileError(error)) throw error
      cfg.log('fanote conversion: the handwriting of a note cannot be put back now', { path: item.mainPath, error: String(error.message || error) })
      return false
    }
  }
  /**
   * The archive has them by now, byte for byte. One that somebody changed since stays. The caller has their locks, and the last look
   * and the delete are one step: nothing this process saves can come in between.
   */
  const dropCopies = async (root, item) => {
    for (const [relative, place] of copiesOf(item)) {
      const file = await at(root, place, item.mainPath)
      try {
        if (sha256(fs.readFileSync(file)) !== item.legacy[relative]) continue
        fs.unlinkSync(file)
      } catch (error) { unlessMissing(null)(error); continue }
      removedNow.add(place)
    }
    delete item.giving
    delete item.back
  }

  /** False for a damaged archive too. Throws when the drive does not give it out. */
  const entriesMatch = async (archivePath, item) => {
    try {
      const { archive } = await store.readFanoteFile(archivePath)
      if (archive.kind !== item.kind || archive.readOnly) return false
      const all = await archive.readAll()
      const names = [...all.keys()].filter((name) => name !== layout.ENTRY.preview)
      const wanted = Object.keys(item.entries)
      if (names.length !== wanted.length) return false
      return wanted.every((entry) => all.has(entry) && sha256(all.get(entry)) === item.legacy[item.entries[entry]])
    } catch (error) {
      return ifDamaged(false)(error)
    }
  }

  /**
   * The archives of a run are written down one by one: the journal lists every note and is saved only now and then, so a
   * kill leaves notes that are 'planned' there although their archive is written. `done` false: about to write `sha256`.
   */
  const logWritten = async (root, item, line) => {
    const handle = await fsp.open(path.join(backupDirOf(root, item.migrationId), WRITTEN_LOG), 'a', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify({ note: item.mainPath, target: item.target, plan: item.backupSub ?? '', ...line })}\n`)
      if (!line.done) await handle.sync()
    } finally { await handle.close() }
  }

  /**
   * Whether the archive at the item's name is the one this item wrote before a kill: written to the end, or byte for byte
   * what it was about to write. An archive of anybody else that has the name is never taken for it.
   */
  const wroteItself = async (root, item) => {
    const archive = await at(root, item.target, item.mainPath)
    if (!await exists(archive)) return false
    const text = await fsp.readFile(path.join(backupDirOf(root, item.migrationId), WRITTEN_LOG), 'utf8').catch(unlessMissing(''))
    let last = null
    for (const row of text.split('\n')) {
      // The last line of a killed run may be cut off.
      let line = null
      try { line = JSON.parse(row) } catch { continue }
      if (line?.note === item.mainPath && line.target === item.target && line.plan === (item.backupSub ?? '')) last = line
    }
    return Boolean(last) && (last.done === true || await hashFileStreaming(archive) === last.sha256)
  }

  /** Reads every legacy file of the item (from the vault, else from the backup) and checks the journal's hash. */
  const loadBytes = async (root, item, notOurs) => {
    const bytes = new Map()
    let kept = null
    for (const relative of Object.keys(item.legacy)) {
      let data = null
      const elsewhere = relative === notOurs || !holdsFile(item, relative)
      if (!elsewhere) try { data = await fsp.readFile(await at(root, relative)) } catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (data) {
        if (sha256(data) !== item.legacy[relative]) return { changed: relative }
      } else {
        data = await fsp.readFile(backupPathOf(root, item, relative)).catch(unlessMissing(null))
        if (!data || sha256(data) !== item.legacy[relative]) return { missing: relative }
        if (!elsewhere && !item.keep.includes(relative)) kept ??= relative
      }
      bytes.set(relative, data)
    }
    // A run takes files away only once the archive is there. Without it, the user deleted this one or its share is away: an
    // archive made from the backup would be on the disk underneath, and the files on the other drive would go.
    if (kept && !await exists(await at(root, item.target, item.mainPath))) return { missing: kept }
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
    } catch (error) {
      return ifDamaged(false)(error)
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

  /**
   * Whether a note that gets a Konflikt name is still the only one of its old name: `X.fanote` is of another kind (X.pdf) and
   * no other note called X.md was converted here. Only then may the old name lead to it.
   */
  const nameIsUnclaimed = async (root, journal, item) => {
    if (journal.items.some((other) => other !== item && other.mainPath === item.mainPath && !['reverted', 'superseded', 'excluded', 'failed'].includes(other.state))) return false
    const candidate = layout.archiveCandidates(item.mainPath)[0]
    if (!candidate) return false
    const holder = await store.peekFanote(await at(root, candidate.archive, item.mainPath))
    // Not known now: the note waits with its old files instead of losing its name.
    if (isFileError({ code: holder.error }) && holder.error !== 'ENOENT') throw errorOf(holder.error, `${holder.error}: ${candidate.archive}`)
    return Boolean(holder.kind) && !holder.error && !layout.candidateMatches(candidate, holder.kind, holder.legacyExtension)
  }

  const mayHaveOldName = async (root, journal, item) => item.target === item.desired || item.naming === 'numbered' || nameIsUnclaimed(root, journal, item)

  /** Notes of earlier versions, which wrote an alias for numbered names only. */
  const catchUpAliases = async (root, journal) => {
    const loc = await locatorFor(root)
    const changed = await catchUp(root, journal.items, {
      peek: async (item) => (loc.offlineUnder(item.mainPath) ? null : store.peekFanote(await at(root, item.target, item.mainPath))),
      mayHave: async (item) => (item.naming === 'import' ? !isConflictCopy(item) : mayHaveOldName(root, journal, item)),
      log: cfg.log,
    })
    if (!changed) return
    journal.touch()
    await journal.flush()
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

  // An `excluded` note was never written: its legacy files stay, so it still shows what it references. Only the last entry of a note
  // says what it is now: one that was left out and joins again would keep its own files for ever, and be planned for ever.
  const referencedElsewhere = (journal, item, relative) => journal.items.some((other) => other !== item
    && (!FINAL_STATES.has(other.state) || other.state === 'excluded') && holdsFile(other, relative) && !other.keep.includes(relative)
    && journal.items.findLast((last) => last.mainPath === other.mainPath) === other)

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
    for (const other of journal.items) if (!FINAL_STATES.has(other.state)) for (const relative of filesOf(other)) claimed.add(relative)
    const scan = await scanVault(root, loc)
    const { notes, skipped, loose } = await findFamilies(root, withArriving(scan, cfg.arriving(root)), claimed, loc, journal)
    const ids = new Set()
    // Notes nobody can read now may show any of them.
    if (skipped.length || scan.unreadable.size) ids.add('*')
    for (const note of [...notes, ...loose.map((main) => ({ kind: 'famd', main }))]) {
      if (note.kind === 'story') continue
      for (const file of [note.kind === 'pdf' ? null : note.main, note.famd]) {
        if (!file) continue
        const text = await loc.physical(file.path).then((physical) => fsp.readFile(physical, 'utf8')).catch(() => null)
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

  /** Whether the handwriting `famd` of `item`, changed by now, is that of the other note of its name, loose or an archive already. */
  const isOfTheOther = async (root, journal, item, famd) => {
    const { dir, stem } = splitStem(item.mainPath)
    const loc = await locatorFor(root)
    const others = []
    for (const extension of MAIN_EXTENSIONS) {
      const relative = `${dir}${stem}${extension}`
      if (fold(relative) !== fold(item.mainPath) && await exists(await at(root, relative, item.mainPath))) others.push(relative)
    }
    const written = await fsp.readFile(await at(root, famd, item.mainPath), 'utf8')
    const claims = async (file) => claimsInk(written, await fsp.readFile(file, 'utf8').catch(unlessMissing('')))
    if (item.kind === 'markdown') {
      const main = await at(root, item.mainPath)
      if (await claims(await exists(main) ? main : backupPathOf(root, item, item.mainPath))) return false
    }
    for (const relative of others) if (/\.pdf$/iu.test(relative) || await claims(await at(root, relative, item.mainPath))) return true
    if (item.kind === 'pdf') return await textArchiveOf(loc, famd, written) !== null
    return !hasTypedText(written) && pdfConverted(journal, loc)(dir, stem)
  }

  /**
   * The `.famd` of a note when it is not the one the note was planned with, but a new file. A run removes the note itself
   * first and its `.famd` last, so without the note its own one is gone or about to go, and what is there now was made since:
   * by the other note of this name, or by the sync. It must not get into the archive, which has the note's own one (as the
   * backup does), and the archive must not be made again because of it: the handwriting in it would be in the vault no more.
   * It stays where it is and is converted as what it is. Null when it is the note's own, also one that was edited.
   */
  const newHandwriting = async (root, journal, item) => {
    const famd = item.kind === 'famd' ? null : item.entries[layout.ENTRY.noteFamd]
    if (!famd || !holdsFile(item, famd)) return null
    const file = await at(root, famd, item.mainPath)
    if (!await exists(file) || await hashFileStreaming(file) === item.legacy[famd]) return null
    return !await exists(await at(root, item.mainPath)) || await isOfTheOther(root, journal, item, famd) ? famd : null
  }

  /**
   * The other note of the name wrote over the handwriting of `item`, whose own is in the backup already: the journal says so from now
   * on. After a kill the next handwriting at that place would look like an edit of it, and the older one would be in no note.
   */
  const onlyInBackup = async (root, journal, item, relative) => {
    if (item.state !== 'planned' || !await exists(await at(root, item.mainPath))) return false
    const backup = backupPathOf(root, item, relative)
    if (await hashFileStreaming(backup).catch(unlessMissing(null)) !== item.legacy[relative]) return false
    item.fromBackup = { ...item.fromBackup, [relative]: path.relative(abs(root, BACKUP_ROOT), backup).split(path.sep).join('/') }
    await journal.flush()
    return true
  }

  /** The locked part of one note. Returns 'removed' | 'replan' | 'gone'. */
  const convertLocked = async (root, journal, item) => {
    const backupId = item.migrationId
    let notOurs = await newHandwriting(root, journal, item)
    if (notOurs && await onlyInBackup(root, journal, item, notOurs)) notOurs = null
    const removable = filesOf(item).filter((relative) => relative !== notOurs && !item.keep.includes(relative))
    // 1. bytes of the legacy files (or of the backup for files an interrupted run already removed)
    let bytes = null
    const besideIt = path.dirname(await at(root, item.mainPath))
    const folderNow = () => folderIdOf(besideIt)
    const folder = await folderNow()
    const present = new Set()
    for (const relative of removable) if (await exists(await at(root, relative, item.mainPath))) present.add(relative)
    if (item.state === 'planned') {
      if (!item.wroteTarget && await wroteItself(root, item)) item.wroteTarget = true
      const loaded = await loadBytes(root, item, notOurs)
      if (loaded.changed || (!loaded.missing && !notOurs && await arrivedSince(root, journal, item))) return 'replan'
      if (loaded.missing) {
        // A legacy file vanished (deleted or moved by the user) before anything was written and it is in no backup:
        // there is nothing left to convert for this plan. The item is retired (not a failure that blocks the run); any
        // legacy file still in the vault is planned again by the run's "new notes" pass.
        // What it had from the backup only is in no file of the vault: the note may have another name now.
        await giveBackOwn(root, journal, item)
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
        await dropAliases(root, [item], cfg.log)
        item.target = resolved.target
        delete item.alias
        await journal.flush()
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
        const { bytes: archiveBytes, manifest } = await cfg.writeFanote({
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
        await makeFolders(path.dirname(archivePath))
        try {
          const hash = sha256(archiveBytes)
          await logWritten(root, item, { sha256: hash })
          await store.writeFanoteFile(archivePath, archiveBytes, { exclusive: true, expectedEntries: entries })
          await logWritten(root, item, { sha256: hash, done: true })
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
      item.folder = folder
      item.state = 'verified'
      journal.touch()
    }
    // A share that went away while the files were removed: none of them is there, and neither is the archive.
    if (item.folder && item.folder !== folder && !await exists(await at(root, item.target, item.mainPath))) throw errorOf('EAGAIN', `${item.target} is not there now`)
    // 5. remove the legacy files (the backup holds them). Every file is checked before the first one goes: a note
    // edited meanwhile is planned again whole, never left half removed.
    if (!notOurs && await arrivedSince(root, journal, item)) return 'replan'
    const toRemove = []
    let renamedBackup = false
    for (const relative of removable) {
      if (referencedElsewhere(journal, item, relative)) continue
      const target = await at(root, relative, item.mainPath)
      if (!await exists(target)) {
        // The share of the note went away since: the archive found here is the one written on the disk underneath. Side
        // pages and pictures can be on the drive of the vault and stay.
        if (present.has(relative)) await vaultIsThere(root, besideIt)
        if (present.has(relative) && await folderNow() !== folder) {
          if (await exists(await at(root, item.target, item.mainPath)) && await exists(backupDirOf(root, backupId))) await moveAside(root, backupId, item.target)
          item.state = 'planned'
          throw errorOf('EAGAIN', `${relative} is not there now`)
        }
        continue
      }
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
    // The files above are from the vault itself. If the archive was written while a share was away, it is on the disk
    // underneath: it is written again.
    if (toRemove.length && !await exists(await at(root, item.target, item.mainPath))) {
      if (toRemove.length === removable.length) item.state = 'planned'
      throw errorOf('EAGAIN', `${item.target} is not there now`)
    }
    await vaultIsThere(root, besideIt)
    // On disk before the first old file goes, also for those of an earlier run (`finishFailed`).
    if (await mayHaveOldName(root, journal, item)) {
      await claimAlias(root, journal.items, item)
      await vaultIsThere(root, besideIt)
    }
    let keptEdited = false
    for (const relative of toRemove) {
      const file = await at(root, relative, item.mainPath)
      // A save may have landed since the check above: look again right before the file goes, keep it when it changed.
      const hash = await hashFileStreaming(file).catch(unlessMissing(null))
      if (hash === null && await folderNow() !== folder) throw errorOf('EAGAIN', `${relative} is not there now`)
      if (hash !== item.legacy[relative]) {
        if (hash === null || relative !== item.entries[layout.ENTRY.noteFamd] || !await isOfTheOther(root, journal, item, relative)) keptEdited = true
        continue
      }
      await fsp.unlink(file)
      removedNow.add(relative)
      if (item.kind === 'story') await removeEmptyDirs(root, relative, item.mainPath)
    }
    // A file of the note may have been saved between the check of step 5 and the delete, by a program or a sync that
    // takes no lock: its note comes back from the backup and is converted with it.
    if (keptEdited || (toRemove.length && !notOurs && await arrivedSince(root, journal, item))) return 'replan'
    await dropCopies(root, item)
    item.state = 'removed'
    delete item.error
    delete item.folder
    journal.touch()
    return 'removed'
  }

  /**
   * Notes of earlier runs whose archive is verified, but whose old files could not all be deleted (one was locked, or
   * their share went away): deleted now, before new notes are planned. What cannot be deleted yet stays with its note
   * (`journal.held`): planned as a note of its own, it would get one more archive in every pass.
   */
  const finishFailed = async (root, journal, prefixes) => {
    if (!journal) return
    journal.held = new Set()
    const failed = journal.items.filter((item) => item.state === 'failed' && item.failedAt === 'verified' && !underPrefix(item.mainPath, prefixes)
      && !(migrationOpen(journal) && item.migrationId === journal.data.id))
    for (const item of failed) {
      const left = []
      const hold = () => { for (const relative of left) journal.held.add(relative) }
      try {
        for (const relative of filesOf(item)) if (!item.keep.includes(relative) && await exists(await at(root, relative, item.mainPath))) left.push(relative)
        if ((await locatorFor(root)).offlineUnder(item.mainPath) || await isBusy(item) || !await writableFor(root, item.mainPath)) { hold(); continue }
        await cfg.withNoteLock(lockPathsOf(item), async () => {
          const there = await exists(await at(root, item.target, item.mainPath))
          // Nothing beside it is here: its share is still away (side pages are on the drive of the vault), or the user
          // deleted the rest.
          if (!there && left.every((relative) => relative.startsWith(`${INTERNAL}/`))) return hold()
          if (there) {
            item.state = 'verified'
            if (await convertLocked(root, journal, item) === 'removed') return
          }
          // Its archive is gone (deleted or renamed), or a file was changed since: what is left is a note of its own now.
          // With the main file the old name is that note's too: it must not lead to the archive any more.
          if (left.includes(item.mainPath)) {
            await dropAliases(root, [item], cfg.log)
            if (item.alias === true) throw errorOf('EAGAIN', `The old name of ${item.target} cannot be taken back now`)
            item.alias = false
          }
          item.keep.push(...left)
          item.state = 'removed'
          delete item.error
          delete item.folder
        })
      } catch (error) {
        item.state = 'failed'
        if (error?.code === 'ENOSPC' || error?.code === VAULT_AWAY) throw error
        hold()
        cfg.log('fanote conversion: the old files of a note could not be deleted yet', { path: item.mainPath, error: String(error?.message || error) })
      }
      journal.touch()
    }
    if (failed.length) await journal.flush()
  }

  /**
   * A note that is planned again while its `.famd` is not its own (`newHandwriting`), or was not before: where the bytes it was
   * planned with are, for the new plan (`takeOwnInk`). From the backup, else from the archive this note wrote. Without this the
   * new plan would take the other handwriting, and its own would be in the backup only. Also side pages that changed after
   * the PDF was gone and lack something of the planned ones: they stay loose as well.
   */
  const keepOwnInk = async (root, journal, item) => {
    const planned = async (entry) => {
      const relative = item.entries[entry]
      const sha = item.legacy[relative]
      const file = backupPathOf(root, item, relative)
      if (await hashFileStreaming(file).catch(unlessMissing(null)) === sha) return { file, sha }
      const written = await at(root, item.target, item.mainPath)
      const bytes = await exists(written) ? await store.readFanoteFile(written).then(({ archive }) => archive.read(entry)).catch(ifDamaged(null)) : null
      return bytes && sha256(bytes) === sha ? { bytes, sha } : null // neither has it: only what is in the vault is left
    }
    const own = async (entry, { file, bytes, sha }) => {
      const relative = item.entries[entry]
      const kept = file ?? path.join(backupDirOf(root, item.migrationId), `own-${sha.slice(0, 12)}`, ...relative.split('/'))
      if (!file && await hashFileStreaming(kept).catch(unlessMissing(null)) !== sha) await writeExclusive(kept, bytes)
      return { path: relative, sha, size: item.sizes?.[relative] ?? 0, backup: path.relative(abs(root, BACKUP_ROOT), kept).split(path.sep).join('/') }
    }
    // Found by a run that was killed: with the note's own files back, it looks like an edit of them.
    if (item.ownInk || item.ownSide) return
    const { noteFamd, sidePages } = layout.ENTRY
    const famd = item.kind === 'famd' ? null : item.entries[noteFamd]
    if (famd && (!holdsFile(item, famd) || await newHandwriting(root, journal, item))) {
      const there = await planned(noteFamd)
      if (there) item.ownInk = await own(noteFamd, there)
      else if (!holdsFile(item, famd)) nowLost(root, item, famd)
    }
    const side = item.entries[sidePages]
    if (side && (!holdsFile(item, side) || !await exists(await at(root, item.mainPath)))) {
      const now = await fsp.readFile(await at(root, side, item.mainPath)).catch(unlessMissing(null))
      const there = !holdsFile(item, side) || (now && sha256(now) !== item.legacy[side]) ? await planned(sidePages) : null
      const text = async () => Buffer.from(there.bytes ?? await fsp.readFile(there.file)).toString('utf8')
      if (there && (!holdsFile(item, side) || !containsHandwriting(now.toString('utf8'), await text()))) item.ownSide = await own(sidePages, there)
      else if (!there && !holdsFile(item, side)) nowLost(root, item, side)
    }
    if (item.ownInk || item.ownSide) await journal.flush()
  }

  const replanItems = async (root, journal, replans, options = {}) => {
    const kept = new Set()
    for (const item of replans) {
      await vaultIsThere(root, path.dirname(await at(root, item.mainPath)))
      try {
        // First: with the note's own file back, its handwriting could not be told from the other one any more.
        await keepOwnInk(root, journal, item)
        await putBackRemoved(root, item)
        // The archive this note wrote holds the old legacy bytes (also in the backup): it goes into the backup, so the
        // edited note is converted under its own name instead of beside a stale twin.
        const written = await at(root, item.target, item.mainPath)
        if (item.wroteTarget && await exists(written)) {
          if (await entriesMatch(written, item)) {
            // Its files are all back, or it is the only one in the vault that has them: the backup could not be reached.
            for (const relative of filesOf(item)) {
              if (!item.keep.includes(relative) && !await exists(await at(root, relative, item.mainPath))) throw errorOf('EAGAIN', `${relative} is not back`)
            }
            // First the name: when the drive fails at one of the two, this is done again.
            await dropAliases(root, [item], cfg.log)
            await moveAside(root, item.migrationId, item.target)
            removedNow.add(item.target)
          } else kept.add(item.mainPath)
        }
      } catch (error) {
        // The drive failed at one of its files: this note waits, the others go on.
        if (!isFileError(error)) throw error
        await vaultIsThere(root, path.dirname(await at(root, item.mainPath)))
        cfg.log('fanote conversion failed for a note', { path: item.mainPath, error: String(error.message || error) })
        await settleFailure(root, journal, item, error)
        journal.touch()
        continue
      }
      item.state = 'superseded'
      // Its `.famd`, planned as a page of its own by an earlier version, joins it.
      for (const other of journal.items) if (plannedPage(other, item)) other.state = 'superseded'
    }
    const claimed = new Set(journal.held)
    for (const item of journal.items) if (item.migrationId === journal.data.id && !FINAL_STATES.has(item.state)) for (const relative of filesOf(item)) claimed.add(relative)
    const { items: fresh } = await planItems(root, journal, journal.data.id, 'numbered', claimed, options)
    // Notes found during a run (new, edited, or visible since a fix, like linked folders after beta.5) are backed up in
    // their own folder of the run, so no file of theirs meets a backup the run already made under the same path.
    const backupSub = `found-${crypto.randomBytes(6).toString('hex')}`
    for (const item of fresh) item.backupSub = backupSub
    const useNaming = (item) => (kept.has(item.mainPath) || journal.migration.mode === 'straggler' ? 'konflikt' : 'numbered')
    for (const item of fresh) item.naming = useNaming(item)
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
   * the legacy format: its own archive, a duplicate of the legacy files that stay, goes into the backup, and what it had from the
   * backup only goes into the vault (`giveBackOwn`). Returns 'retry' or 'failed', or 'deferred' when that is not possible now.
   */
  const settleFailure = async (root, journal, item, error) => {
    item.attempts = (item.attempts || 0) + 1
    item.error = String(error?.message || error)
    const removable = filesOf(item).filter((relative) => !item.keep.includes(relative))
    let partlyRemoved = false
    let unsure = false
    try {
      for (const relative of removable) if (!await exists(await at(root, relative, item.mainPath))) partlyRemoved = true
    } catch (problem) {
      // Not known what is there: only an archive that was verified may stand for the files, and nothing is moved.
      if (!isFileError(problem)) throw problem
      unsure = true
      partlyRemoved ||= item.state === 'verified'
    }
    if (item.attempts < MAX_ATTEMPTS) {
      // written -> planned (the archive is written again under the same name); verified keeps its verified archive.
      if (item.state === 'written' || item.state === 'failed') item.state = 'planned'
      return 'retry'
    }
    // Some legacy files are gone already (only after the archive was verified): the archive holds the note and stays.
    item.failedAt = partlyRemoved ? 'verified' : 'planned'
    const written = await at(root, item.target, item.mainPath).catch(() => null)
    if (!partlyRemoved && !unsure && item.wroteTarget && written && await exists(written).catch(() => false)) {
      try {
        if (await entriesMatch(written, item)) {
          await moveAside(root, item.migrationId, item.target)
          await dropAliases(root, [item], cfg.log)
          removedNow.add(item.target)
        }
      } catch { /* the archive stays; the legacy files stay too */ }
    }
    // The last thing: until it is done the note is not given up, and the next run tries again.
    if (!partlyRemoved && !await givenBack(root, journal, item)) {
      item.attempts = MAX_ATTEMPTS - 1
      item.state = 'planned'
      return 'deferred'
    }
    item.state = 'failed'
    return 'failed'
  }

  /**
   * Converts up to `limit` notes of the current migration (planning it first when needed). Safe to call repeatedly:
   * the renderer calls it once per batch of 50 and syncs in between. Returns the progress summary plus
   * `{ converted, deferred, stopped, empty, skipped, removedPaths }`. `removedPaths` lists the vault paths this call
   * removed (legacy files, archives moved into the backup); the renderer marks them deleted for sync.
   * Options: `exclude` (shared roots), `maxArchiveBytes`, `explicit` (see planItems), `stragglers`, `listCopies` (see listWaits),
   * `open` (the notes the window shows: a copy that would go with its note is not taken away under the pen, the note waits).
   */
  const runBatch = async (root, { limit = BATCH_SIZE, stragglers = false, exclude = [], maxArchiveBytes = 0, explicit = false, listCopies = {}, open: openNotes = [] } = {}) => {
    if (running.has(root)) throw errorOf('busy', 'Die Umwandlung läuft bereits.')
    running.add(root)
    removedNow = new Set()
    openNow = new Set(openNotes.map(fold))
    locators.delete(root)
    stayingWorksheets.delete(root)
    try {
      vaultFolders.set(root, await folderIdOf(root))
      await repairQuietly(root)
      const prepared = await prepare(root, { stragglers, exclude, maxArchiveBytes, explicit, listCopies })
      if (prepared.journal) {
        prepared.journal.neverAnew = true
        await catchUpAliases(root, prepared.journal)
      }
      if (prepared.empty || !prepared.journal) return { ...summarize(prepared.journal), converted: 0, deferred: 0, stopped: false, empty: true, skipped: prepared.skipped, removedPaths: [...removedNow] }
      const { journal } = prepared
      if (journal.items.some((item) => OPEN_STATES.has(item.state))) await assertReadable(root)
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
              // What it has from the backup only waits there, and the next plan takes it (`ownOf`): nothing can be written here.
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
            if (error?.code === 'ENOSPC' || error?.code === UNREADABLE) { await journal.flush(); throw error }
            if (error?.code === VAULT_AWAY) throw error
            await vaultIsThere(root, path.dirname(await at(root, item.mainPath)))
            outcome = await settleFailure(root, journal, item, error)
            journal.touch()
          }
          if (outcome === 'deferred') { deferredItems.add(item); deferred += 1 } else if (outcome === 'replan') replans.push(item)
          else if (outcome === 'retry') retried += 1
          else if (outcome === 'removed') { converted += 1; if (item.adopted) duplicates += 1 }
          await journal.maybeFlush(every)
          await sleepTick()
        }
        if (stopped || converted >= limit) {
          if (replans.length) await replanItems(root, journal, replans, { exclude, maxArchiveBytes, explicit, listCopies })
          break
        }
        if (replans.length) await replanItems(root, journal, replans, { exclude, maxArchiveBytes, explicit, listCopies })
        else {
          // New legacy notes that appeared during the run join the migration.
          const added = await replanItems(root, journal, [], { exclude, maxArchiveBytes, explicit, listCopies })
          if (!added && !retried) break
        }
      }
      const open = journal.items.some((item) => item.migrationId === journal.data.id && OPEN_STATES.has(item.state))
      if (!open && !stopped) {
        journal.migration.finishedAt = new Date(cfg.now()).toISOString()
        await writeBackupInfo(root, journal.data.id, { finishedAt: journal.migration.finishedAt, notes: summarize(journal).total }).catch(() => {})
      }
      await journal.flush()
      if (journal.vaultAway) throw errorOf(VAULT_AWAY, VAULT_AWAY_TEXT)
      // Only a run that is still open needs it.
      if (journal.migration.finishedAt) await fsp.rm(path.join(backupDirOf(root, journal.data.id), WRITTEN_LOG), { force: true }).catch(() => {})
      return { ...summarize(journal), converted, duplicates, deferred, stopped, empty: false, skipped: [...(prepared.skipped || []), ...skippedNow], removedPaths: [...removedNow] }
    } finally {
      vaultFolders.delete(root)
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
      for (const relative of filesOf(item)) {
        if (!asked.has(relative) || item.keep.includes(relative)) continue
        // Not known is not removed: the sync keeps what this does not name.
        if (!await at(root, relative, item.mainPath).then(exists).catch(() => true)) result.push(relative)
      }
    }
    return [...new Set(result)]
  }

  /**
   * Before the server is asked to close its gate (claim): what a run would convert, and whether there is room. Reads
   * only file sizes (no hashes, nothing written). Throws `no-space`, or that the alias list cannot be read.
   */
  const preflight = async (root, { exclude = [], maxArchiveBytes = 0 } = {}) => {
    const journal = await loadJournal(root)
    const claimed = new Set()
    if (journal) for (const item of journal.items) if (!FINAL_STATES.has(item.state) && item.state !== 'failed') for (const relative of filesOf(item)) claimed.add(relative)
    const loc = await locatorFor(root)
    const scan = await scanVault(root, loc)
    const prefixes = normalizePrefixes(exclude)
    const { notes } = await findFamilies(root, withArriving(scan, cfg.arriving(root)), claimed, loc, journal)
    if (notes.length || claimed.size) await assertReadable(root)
    let bytes = 0
    let largest = 0
    let total = 0
    const tooLarge = []
    for (const note of notes) {
      if (underPrefix(note.main.path, prefixes)) continue
      const size = note.kind === 'story' ? note.main.files.reduce((sum, file) => sum + file.size, 0) : (note.main.size || 0) + (note.famd?.size || 0)
      if (maxArchiveBytes && size > maxArchiveBytes) { tooLarge.push({ path: note.main.path, bytes: size }); continue }
      bytes += size
      largest = Math.max(largest, size)
      total += 1
    }
    const open = journal ? journal.items.filter((item) => item.migrationId === journal.data.id && OPEN_STATES.has(item.state)).length : 0
    if (!total) return { total: open, bytes: 0, needed: 0, free: null, tooLarge }
    const hardLinks = await hardLinksWork(root)
    const needed = Math.ceil(bytes * (SPACE_FACTOR + (hardLinks ? 0 : 1)) + (hardLinks ? largest : 0))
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
    // Handwriting and side pages that could not go back to their place, as long as they are there.
    const apart = []
    for (const item of new Set([...lastItems(journal), ...journal.items.filter((item) => item.left)])) {
      if (!['failed', 'excluded', 'reverted', 'superseded'].includes(item.state)) continue
      for (const [relative, place] of Object.entries(item.back ?? {})) {
        if (relative === place) continue
        const names = relative === item.entries[layout.ENTRY.noteFamd] ? [place, place.replace(/\.famd$/iu, layout.FANOTE_EXTENSION)] : [place]
        for (const name of names) if (await at(root, name, item.mainPath).then(exists).catch(() => false)) { apart.push({ note: item.mainPath, path: name }); break }
      }
    }
    // What was in the backup only and is not there any more.
    const lost = new Map()
    for (const item of journal.items) for (const [relative, backup] of Object.entries(item.lost ?? {})) lost.set(`${relative}\0${backup}`, { note: item.mainPath, path: relative, backup: `${BACKUP_ROOT}/${backup}` })
    return { ...summary, apart, lost: [...lost.values()], phase: summary.reverted ? 'reverted' : summary.finished ? 'finished' : 'running', startedAt: journal.migration.startedAt, finishedAt: journal.migration.finishedAt || null, revertPending, runsToRevert: open }
  }

  // Convert back -----------------------------------------------------------------------------------------------------

  /**
   * Whole or not at all: half a file of a killed undo would be other content for the next one. Never replaces a file.
   * `rightsOf`: the backup of the original, whose permissions it gets back. Only at the end: nothing can be written to
   * a file that is read-only. `below`: a folder that has to be there; only what is missing inside it is created. The folder
   * of a share that went away would be made anew on the disk underneath, and the note written there.
   */
  const writeExclusive = async (target, data, rightsOf = null, below = null) => {
    if (below === null) await makeFolders(path.dirname(target))
    else {
      if (!await exists(below)) throw errorOf('ENOENT', `${below} is not there now`)
      let directory = below
      for (const name of path.relative(below, path.dirname(target)).split(path.sep).filter(Boolean)) {
        directory = path.join(directory, name)
        await fsp.mkdir(directory).catch((error) => { if (error?.code !== 'EEXIST') throw error })
      }
    }
    const temporary = temporaryBeside(target)
    try {
      const handle = await fsp.open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(data)
        await handle.sync()
      } finally {
        await handle.close()
      }
      // Some shares keep no permissions; the note is whole without them.
      if (rightsOf) await fsp.stat(rightsOf).then((info) => fsp.chmod(temporary, info.mode & 0o777)).catch(() => {})
      if (await moveExclusive(temporary, target) !== 'moved') throw errorOf('EEXIST', `${target} exists`)
    } finally {
      await fsp.rm(temporary, { force: true }).catch(() => {})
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
    await makeFolders(targetDir)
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
    const returnedRuns = new Set((await returnedOf(root, journal)).map((item) => item.migrationId))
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
          else if (child.isFile() && child.name !== BACKUP_INFO && child.name !== WRITTEN_LOG) { files += 1; bytes += (await fsp.stat(path.join(dir, child.name)).catch(() => ({ size: 0 }))).size }
        }
      }
      await walk(directory)
      const createdAt = info.createdAt || (stat ? new Date(stat.mtimeMs).toISOString() : null)
      const ageDays = createdAt ? Math.floor((cfg.now() - Date.parse(createdAt)) / 86_400_000) : 0
      const migration = journal?.data.migrations[entry.name]
      const returned = Boolean(migration?.revertedAt) && returnedRuns.has(entry.name)
      result.push({
        id: entry.name,
        createdAt,
        device: info.device || null,
        notes: info.notes ?? migration?.notes ?? null,
        files,
        bytes,
        ageDays,
        offerDelete: ageDays >= BACKUP_OFFER_DELETE_DAYS,
        reverted: Boolean(migration?.revertedAt) && !returned,
        inProgress: Boolean(migration && !migration.finishedAt && !migration.revertedAt),
        // Only a run of this device can be restored from its backup.
        revertible: Boolean(migration && (!migration.revertedAt || returned)),
        ...(migration?.revertedAt ? null : await importDetails(directory, (target) => at(root, target))),
      })
    }
    return result.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  const deleteBackup = async (root, id) => {
    if (!/^[a-z0-9-]{8,64}$/u.test(String(id))) throw errorOf('bad-id', 'Ungültige Sicherung.')
    if (running.has(root)) throw errorOf('busy', 'Die Umwandlung läuft bereits.')
    const journal = await loadJournal(root)
    if (journal && journal.data.migrations[id] && !journal.data.migrations[id].finishedAt && !journal.data.migrations[id].revertedAt) {
      throw errorOf('in-progress', 'Die Umwandlung läuft noch; ihre Sicherung bleibt erhalten.')
    }
    await fsp.rm(backupDirOf(root, id), { recursive: true, force: true })
    if (journal?.data.migrations[id]) { journal.data.migrations[id].backupDeleted = true; await journal.flush() }
    return { deleted: id }
  }

  const archiveMatchesJournal = async (archivePath, item) => {
    if (!await exists(archivePath)) return { present: false, folderMissing: await missingWhat(archivePath) === 'folder' }
    try {
      const { archive } = await store.readFanoteFile(archivePath)
      const all = await archive.readAll()
      const unchanged = await entriesMatch(archivePath, item)
      return { present: true, archive, all, unchanged }
    } catch (error) {
      // The drive, not the archive (also "not there", right after it was): with the backup in its place what was edited
      // since would be gone from the vault.
      if (isFileError(error)) throw error
      return { present: true, unreadable: true, unchanged: false }
    }
  }

  const asidePathOf = (root, id, relative) => path.join(backupDirOf(root, id), 'edited-archives', ...relative.split('/'))
  const moveAside = async (root, id, relative) => {
    const destination = asidePathOf(root, id, relative)
    await makeFolders(path.dirname(destination))
    let final = destination
    for (let number = 2; await exists(final); number += 1) final = `${destination}.${number}`
    const source = await at(root, relative)
    try { await fsp.rename(source, final) } catch (error) {
      if (error?.code !== 'EXDEV') throw error
      await fsp.copyFile(source, final, fs.constants.COPYFILE_EXCL)
      await fsp.unlink(source)
    }
  }

  /** Whether the files of a plan can be written: each name is free or has this content already (a killed undo). */
  const planIsFree = async (root, planned, all, hint) => {
    for (const { entry, relative, sharedAsset } of planned) {
      if (sharedAsset) continue
      const file = await at(root, relative, hint)
      if (await exists(file) && await hashFileStreaming(file) !== sha256(all.get(entry))) return false
    }
    return true
  }

  /** Pictures are stored by id and shown by several notes: whatever a note is called, and one that is there stays. */
  const isShared = ({ relative, sharedAsset }) => sharedAsset || relative.startsWith(layout.WORKSHEETS_PREFIX)

  /**
   * Whether a whole note can take the new name `stem`: its files are free, and nothing else has that name that the app or
   * the next import would take for a part of it. `own`: the archive that goes back.
   */
  const nameIsFree = async (root, stem, planned, all, own) => {
    const files = planned.filter((file) => !isShared(file))
    if (!await planIsFree(root, files, all, own)) return false
    const ours = new Set(files.map(({ relative }) => fold(relative)))
    const neighbours = [...MAIN_EXTENSIONS, '.famd'].map((extension) => `${stem}${extension}`)
    neighbours.push(...sidePagesOf(`${stem}.pdf`), ...(fold(own) === fold(`${stem}${layout.FANOTE_EXTENSION}`) ? [] : [`${stem}${layout.FANOTE_EXTENSION}`]))
    const story = `${stem}.story`
    neighbours.push(...(await storyFiles(await at(root, story, own), story)).map((file) => file.path))
    for (const relative of neighbours) if (!ours.has(fold(relative)) && await exists(await at(root, relative, own))) return false
    return true
  }

  /**
   * Where the files of an archive go: `{ planned: [{ entry, relative, sharedAsset }], renamed }`, always one family that
   * the app and the next import take for one note. Every name is looked at before the first file is written. The note gets
   * its old name back, also the side pages or scenes it did not have before. Only a whole note takes another one
   * (`renamed`), never a part of it:
   * - when one of its old names holds other content by now (an old copy that came back, handwriting of another note);
   * - with handwriting it did not have before, when its archive had to take another name (`X.pdf` beside `X.md`:
   *   `X (PDF).fanote`): `X.famd` would be that of `X.md` too.
   * That is the name of its archive when that is another one, else (or when it is taken as well) one with a number.
   * `note`: `{ kind, names, legacyExtension, all }`, what the archive holds.
   */
  const legacyPlanOf = async (root, item, { kind, names, legacyExtension, all }) => {
    const { dir, stem } = splitStem(item.mainPath)
    const planFor = (name, extras) => layout.legacyPathsForArchive(`${name}${layout.FANOTE_EXTENSION}`, kind, names, legacyExtension)
      .map(({ entry, legacyPath, sharedAsset }) => ({ entry, sharedAsset, relative: legacyPath || `${INTERNAL}/fanote-extras/${path.posix.basename(extras)}/${entry}` }))
    // `X.PDF` has its side pages in `X.PDF.famd`.
    const old = planFor(`${dir}${stem}`, item.desired.slice(0, -layout.FANOTE_EXTENSION.length))
      .map((file) => ({ ...file, relative: item.entries[file.entry] || (kind === 'pdf' && file.entry === layout.ENTRY.sidePages ? sidePagesOf(item.mainPath)[0] : file.relative) }))
    const target = item.target.slice(0, -layout.FANOTE_EXTENSION.length)
    const labelled = target !== `${dir}${stem}`
    // Of a conversion that did not finish, the old files can still be there: the handwriting joins them.
    const lateInk = labelled && item.state === 'removed' && old.some(({ entry }) => entry === layout.ENTRY.noteFamd && !item.entries[entry])
    if (!lateInk && await planIsFree(root, old.filter((file) => !isShared(file)), all, item.target)) return { planned: old, renamed: false }
    for (let number = labelled ? 1 : 2; number <= 1000; number += 1) {
      const name = number === 1 ? target : `${target} (${number})`
      const planned = planFor(name, name)
      if (await nameIsFree(root, name, planned, all, item.target)) return { planned, renamed: true }
    }
    throw errorOf('exists', `Für ${item.target} gibt es keinen freien Namen.`)
  }

  /**
   * Writes the files of a plan, each whole and read back; one that is there already stays. Returns whether the vault has
   * all of them now: a picture can be there in another version, then the archive has to be kept.
   */
  const writePlan = async (root, planned, all, hint, backupOf = () => null) => {
    let whole = true
    const beside = path.dirname(await at(root, hint))
    const inVault = planned.some(({ relative }) => relative.startsWith(`${INTERNAL}/`))
    if (inVault) await vaultIsThere(root, beside)
    const belowFor = (relative, destination) => (relative.startsWith(`${INTERNAL}/`) ? root : destination.startsWith(`${beside}${path.sep}`) ? beside : null)
    for (const { entry, relative, sharedAsset } of planned) {
      const wanted = sha256(all.get(entry))
      const destination = await at(root, relative, hint)
      if (!await exists(destination)) {
        await writeExclusive(destination, all.get(entry), backupOf(entry), belowFor(relative, destination))
        if (await hashFileStreaming(destination) !== wanted) throw errorOf('verify-failed', `${relative} wurde nicht korrekt geschrieben.`)
      } else if (await hashFileStreaming(destination) !== wanted) {
        if (!isShared({ relative, sharedAsset })) throw errorOf('exists', `${relative} existiert bereits.`)
        whole = false
      }
    }
    // The archive goes now. A share that was away for some of the files above has only the others. While it is away, its
    // archive is not there either: the files looked at next are those of the vault.
    if (!await exists(await at(root, hint))) throw errorOf('EAGAIN', `${hint} is not there now`)
    if (inVault) await vaultIsThere(root, beside)
    for (const { entry, relative, sharedAsset } of planned) {
      const info = await statIfThere(await at(root, relative, hint))
      if (!info || (!isShared({ relative, sharedAsset }) && info.size !== all.get(entry).byteLength)) throw errorOf('verify-failed', `${relative} wurde nicht korrekt geschrieben.`)
    }
    return whole
  }

  /**
   * Whole-vault undo (11.5): every run that is not converted back yet, newest first (`migrationId` = only that run,
   * "Diese Sicherung wiederherstellen"). Per note: write the legacy family of the archive as it is now, then remove the
   * archive (unchanged since the conversion) or move it into the backup (edited, or under another name). A legacy name
   * that holds other content by now is never replaced: the whole note gets a free one (`legacyPlanOf`). A converted note
   * whose archive is gone (renamed, moved or deleted since) is not brought back: that would undo the user's rename or
   * delete; its files stay in the backup (`gone`). Anything that cannot be done (an unreachable folder, a damaged archive
   * without a backup) is reported and stays as it is; automatic runs wait then, until the undo is finished or the user
   * asks for the new format again (`giveUpUndo`).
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
    let planned = planFor(baseStem)
    let free = await planIsFree(root, planned.filter((file) => !isShared(file)), all, relative)
    for (let number = 2; !free; number += 1) {
      if (number > 1000) throw errorOf('exists', `Für ${relative} gibt es keinen freien Namen.`)
      planned = planFor(`${baseStem} (${number})`)
      free = await nameIsFree(root, `${dir}${baseStem} (${number})`, planned, all, relative)
    }
    const main = planned.find((item) => !item.sharedAsset && !item.relative.startsWith(`${INTERNAL}/`))?.relative ?? relative
    return cfg.withNoteLock([main], async () => {
      await writePlan(root, planned, all, relative)
      await moveAside(root, backupId, relative)
    })
  }

  /**
   * Folders that could not be listed and may hold archives. Not those this user has no right to look into (`lost+found`,
   * the folders of the system on a drive): the app never showed a note of them.
   */
  const notAnswering = (scan) => [...scan.unreadable].filter(([relative, code]) => !['EACCES', 'EPERM'].includes(code) && !scan.files.has(relative) && !scan.stories.has(relative))

  /**
   * The vault shows nothing but what a run or an undo itself writes: its share is away, and the notes found are those of
   * linked folders on other drives. A linked folder is a folder in the vault too, so a vault with only such notes is not empty.
   */
  const onlyMountPoint = async (root) => {
    const own = [BACKUP_ROOT, ALIASES_PATH].map((relative) => path.posix.basename(relative))
    return (await fsp.readdir(root)).every((name) => name === INTERNAL)
      && (await fsp.readdir(abs(root, INTERNAL)).catch(unlessMissing([]))).every((name) => own.includes(name))
  }

  /** The whole-vault undo's last step: every archive still in the vault goes back (`result` collects the outcome). */
  const revertRemainingArchives = async (root, result, skip) => {
    const { archives } = await scanVault(root, await locatorFor(root))
    const todo = [...archives].filter((relative) => !skip.has(relative)).sort()
    if (todo.length) {
      if (await onlyMountPoint(root)) throw errorOf(VAULT_AWAY, VAULT_AWAY_TEXT)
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
    const after = await scanVault(root, await locatorFor(root))
    result.remainingArchives = [...after.archives].sort()
    for (const [folder, code] of notAnswering(after)) if (!result.failed.some((entry) => entry.path === folder)) result.failed.push({ path: folder, error: code })
  }

  /** Notes an undo gave up because their folder was not there, whose archive is there now. */
  const returnedOf = async (root, journal, migrationId = null) => {
    const found = []
    for (const item of journal?.items ?? []) {
      if (item.state !== 'reverted' || item.revertGone !== 'folder' || (migrationId && item.migrationId !== migrationId)) continue
      // A later run has that archive.
      if (journal.items.some((other) => other !== item && !['reverted', 'superseded', 'excluded'].includes(other.state) && fold(other.target) === fold(item.target))) continue
      if (await exists(await at(root, item.target, item.mainPath)).catch(() => false)) found.push(item)
    }
    return found
  }

  const takeBackReturned = async (root, journal, migrationId) => {
    for (const item of await returnedOf(root, journal, migrationId)) {
      item.state = item.goneFrom ?? 'removed'
      for (const name of ['goneFrom', 'revertGone', 'folderMissing']) delete item[name]
      delete journal.data.migrations[item.migrationId]?.revertedAt
      journal.touch()
    }
  }

  const revertVault = async (root, migrationId = null, { allArchives = false } = {}) => {
    if (running.has(root)) throw errorOf('busy', 'Die Umwandlung läuft bereits.')
    running.add(root)
    locators.delete(root)
    try {
      vaultFolders.set(root, await folderIdOf(root))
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
      // It was there a moment ago. Written while the vault is away, the next undo would find it on the disk underneath.
      journal.neverAnew = true
      await takeBackReturned(root, journal, migrationId)
      const runs = migrationId ? [migrationId] : Object.keys(journal.data.migrations).filter((id) => !journal.data.migrations[id].revertedAt)
      const runSet = new Set(runs)
      const settled = new Set(['reverted', 'superseded', 'excluded'])
      const items = journal.items.filter((item) => runSet.has(item.migrationId) && !settled.has(item.state))
      const result = { migrationId: migrationId || journal.data.id, migrations: runs, restored: 0, rewritten: 0, gone: [], goneFolders: 0, failed: [], total: items.length, removedPaths: [] }
      for (const id of runs) if (journal.data.migrations[id]) journal.data.migrations[id].revertStartedAt ??= new Date(cfg.now()).toISOString()
      await journal.flush()
      let handled = 0
      const every = Math.max(cfg.journalEvery, Math.ceil(items.length / 250))
      for (const item of items.reverse()) {
        if (cfg.shouldStop()) { result.stopped = true; break }
        const id = item.migrationId
        const removable = filesOf(item).filter((relative) => !item.keep.includes(relative))
        const outcome = await cfg.withNoteLock([item.mainPath], async () => {
          if ((await locatorFor(root)).offlineUnder(item.mainPath)) return { error: 'Der verknüpfte Ordner dieser Notiz ist gerade nicht erreichbar.' }
          const target = await at(root, item.target, item.mainPath)
          const state = await archiveMatchesJournal(target, item)
          // An undo that was killed before it wrote its journal: the archive goes last, so this note is done.
          // Of a note that was planned again the archive there is the one of its earlier plan, and this plan wrote none.
          const replanned = item.fromBackup && item.state !== 'removed' && !item.wroteTarget
          if (!state.present && !replanned && await exists(asidePathOf(root, id, item.target))) return { rewritten: true, removed: item.target }
          if (state.folderMissing) {
            // A share that is away, or a folder the user deleted or renamed: it cannot be told. So the first time the note stays
            // as it is, and asked again it counts as gone (`takeBackReturned` if its folder comes back after all).
            if (item.folderMissing) return { gone: 'folder' }
            item.folderMissing = true
            journal.touch()
            return { error: 'Der Ordner dieser Notiz ist gerade nicht da.', folder: path.posix.dirname(item.target) }
          }
          delete item.folderMissing
          if (!state.present) {
            const missing = []
            let other = false
            for (const relative of removable) {
              const hash = await hashFileStreaming(await at(root, relative, item.target)).catch(async (error) => {
                if (error?.code !== 'ENOENT') throw error
                await missingWhat(await at(root, relative, item.target))
                return null
              })
              if (hash === null) missing.push(relative)
              else if (hash !== item.legacy[relative]) other = true
            }
            // Renamed, moved or deleted after the conversion: bringing the old files back would duplicate the renamed note
            // or undo the delete. The backup keeps them. A file of that name with other content is another note.
            if (item.state === 'removed' && (missing.length || other)) {
              // Unless the whole vault is away: its folder is empty then.
              if (!await exists(abs(root, JOURNAL_PATH)) || await exists(target)) throw errorOf('EAGAIN', `${item.target} cannot be read now`)
              return { gone: true }
            }
            // Never written, or taken back: only what an interrupted removal took is brought back, and what is there counts.
            await putBackRemoved(root, item)
            await giveBackOwn(root, journal, item)
            return { restored: true }
          }
          let { archive, all } = state
          const wasEdited = !state.unreadable && !state.unchanged
          const backupOf = (entry) => (item.entries[entry] ? backupPathOf(root, item, item.entries[entry]) : null)
          if (state.unreadable) {
            // Nothing in it can be read: the note as it was converted.
            all = new Map()
            for (const [entry, relative] of Object.entries(item.entries)) {
              const bytes = await fsp.readFile(backupOf(entry)).catch(unlessMissing(null))
              if (bytes && sha256(bytes) === item.legacy[relative]) all.set(entry, bytes)
              else if (!item.keep.includes(relative)) return { error: `backup missing: ${relative}` }
            }
          }
          const { planned, renamed } = await legacyPlanOf(root, item, archive && all === state.all
            ? { kind: archive.kind, names: archive.names, legacyExtension: archive.manifest.legacyExtension, all }
            : { kind: item.kind, names: [...all.keys()], legacyExtension: item.legacyExtension, all })
          const whole = await writePlan(root, planned, all, item.target, backupOf)
          if (renamed) {
            const main = planned.find((file) => file.entry === MAIN_ENTRY[item.kind])?.relative ?? item.mainPath
            // Unchanged, it is a note that was converted back, under its new name too.
            item.revertedAs = { mainPath: item.kind === 'story' ? path.posix.dirname(main) : main, legacy: Object.fromEntries(planned.map(({ entry, relative }) => [relative, sha256(all.get(entry))])) }
            cfg.log('fanote undo: the old name holds other content, the note gets another one', { path: item.mainPath, name: item.revertedAs.mainPath })
          }
          // Which note the file is, and the file itself: converted again untouched, it is the same note (planItems).
          delete item.undone
          if (archive?.manifest.created && !renamed && planned.some((file) => file.relative === item.mainPath)) {
            const mark = await at(root, item.mainPath, item.target).then(fileMark).catch(() => null)
            if (mark) item.undone = { created: archive.manifest.created, mark, files: Object.fromEntries(planned.map(({ entry, relative }) => [relative, sha256(all.get(entry))])) }
          }
          if (wasEdited || renamed || !whole || state.unreadable) await moveAside(root, id, item.target)
          else await fsp.unlink(target)
          return { [wasEdited ? 'rewritten' : 'restored']: true, removed: item.target }
        }).catch((error) => ({ error: String(error?.message || error) }))
        if (outcome.error) result.failed.push({ path: item.mainPath, error: outcome.error, ...(outcome.folder ? { folder: outcome.folder } : {}) })
        else {
          if (outcome.gone === 'folder') { item.goneFrom = item.state; result.goneFolders += 1 }
          item.state = 'reverted'
          if (outcome.gone) { item.revertGone = outcome.gone; result.gone.push(item.mainPath) } else if (outcome.restored) result.restored += 1
          else result.rewritten += 1
          if (outcome.removed) result.removedPaths.push(outcome.removed)
          journal.touch()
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
      await dropAliases(root, journal.items.filter((item) => item.state === 'reverted'), cfg.log)
      await journal.flush()
      if (journal.vaultAway) {
        result.failed.push({ path: INTERNAL, error: 'EAGAIN: the vault is not there now' })
        return result
      }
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
      vaultFolders.delete(root)
      running.delete(root)
    }
  }

  /** The .fanote archives in the vault now (the undo waits for none before the server's `done`). */
  const listArchives = async (root) => {
    const scan = await scanVault(root, await locatorFor(root))
    const [failed] = notAnswering(scan)
    if (failed) throw errorOf(failed[1], `${failed[1]}: ${failed[0]}`)
    return { paths: [...scan.archives].sort() }
  }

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
        if (hiddenEntry(entry.name) || entry.isSymbolicLink()) continue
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
        for (const other of await fsp.readdir(directory).catch(unlessMissing([]))) if (twinNames.has(fold(other))) twins.push({ directory, name: other })
      }
      let leftover
      try { leftover = await contentEntries(absolute) } catch (error) { return ifDamaged(null)(error) ?? setAside(relative, absolute, 'unreadable') }
      const { archive, all } = leftover
      if (twins.length) {
        // The same content as the linked note: a duplicate.
        let same = false
        for (const twin of twins.filter((item) => layout.isFanotePath(item.name))) {
          const other = await contentEntries(path.join(twin.directory, twin.name)).catch(ifDamaged(null))
          if (other && other.all.size === all.size && [...all].every(([entry, bytes]) => other.all.has(entry) && sameBytes(other.all.get(entry), bytes))) same = true
        }
        if (!same) {
          const mapped = layout.legacyPathsForArchive(name, archive.kind, [...all.keys()], archive.manifest.legacyExtension)
            .filter(({ legacyPath, sharedAsset }) => legacyPath && !sharedAsset && !legacyPath.startsWith(`${INTERNAL}/`))
          for (const directory of new Set(twins.map((twin) => twin.directory))) {
            let all2 = mapped.length > 0
            for (const { entry, legacyPath } of mapped) {
              const file = await fsp.readFile(path.join(directory, ...legacyPath.split('/'))).catch(unlessMissing(null))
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

  /** The repair as the first step of an import, which holds the vault already. */
  const beforeImport = (root) => {
    locators.delete(root)
    return repairQuietly(root)
  }

  /**
   * An old task list or calendar beside its archive, whose entries the renderer put into the archive and read back
   * (looseLists.ts): into the backup folder, never deleted. False when it changed since, or its archive is not there.
   */
  const setAsideList = async (root, relative, expected) => {
    if (!layout.isListFile(relative)) throw errorOf('bad-path', 'Ungültiger Notizpfad.')
    return cfg.withNoteLock([relative], async () => {
      const source = await at(root, relative)
      const { kind } = await store.peekFanote(await at(root, relative.replace(/\.md$/u, layout.FANOTE_EXTENSION)))
      if (!kind || !await exists(source) || await hashFileStreaming(source) !== expected) return false
      const item = { mainPath: relative, migrationId: newMigrationId() }
      await writeBackupInfo(root, item.migrationId, { createdAt: new Date(cfg.now()).toISOString(), device: cfg.deviceName, notes: 1, kind: 'united-list' })
      await backupFile(root, item, relative, expected)
      if (await hashFileStreaming(backupPathOf(root, item, relative)) !== expected || await hashFileStreaming(source) !== expected) return false
      await fsp.unlink(source)
      return true
    })
  }

  return { beforeImport, physicalPath, repairLinkedLeftovers, listArchives, runBatch, convertVault, convertStragglers, status, exportLegacy, revertVault, listBackups, deleteBackup, prepare, preflight, removedByConversion, setAsideList }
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
  setAsideList: 'fanotes:fanote-convert-set-aside-list',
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
const newNotePolicyFor = async (vaultRoot) => {
  const key = path.resolve(String(vaultRoot))
  let policy = newNotePolicies.get(key)
  if (!policy) {
    const data = await readJson(abs(key, JOURNAL_PATH)).catch(() => null)
    const run = data && data.v === 1 && data.migrations ? data.migrations[data.id] : null
    const revertOpen = data && data.migrations ? Object.values(data.migrations).some((item) => item?.revertStartedAt && !item.revertedAt) : false
    if (run?.finishedAt && !run.revertedAt && !revertOpen) policy = { archives: true, excluded: [] }
  }
  return policy ?? null
}
const newNoteAsArchiveFor = async (vaultRoot, parentRelative) => policyAllows(await newNotePolicyFor(vaultRoot), parentRelative)

const policyAllows = (policy, parentRelative) => layout.newNotesAreArchives(policy, parentRelative, SHARED_INBOX)

/** Run options from the renderer: shared roots to leave alone, the server's per-file limit, a user-started run. */
const runOptions = (options) => ({
  exclude: Array.isArray(options?.exclude) ? options.exclude.filter((value) => typeof value === 'string' && value.length <= 1024).slice(0, 10_000) : [],
  maxArchiveBytes: Number.isFinite(Number(options?.maxArchiveBytes)) && Number(options.maxArchiveBytes) > 0 ? Math.floor(Number(options.maxArchiveBytes)) : 0,
  explicit: options?.explicit === true,
  open: Array.isArray(options?.open) ? options.open.filter((value) => typeof value === 'string' && value.length <= 1024).slice(0, 10_000) : [],
  listCopies: listCopiesOf(options),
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
  // The importer takes the same locks, busy checks and folder links (registerFanoteImportIpc).
  converter.host = { ...host, beforeRun: converter.beforeImport }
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
  handle(CONVERT_CHANNELS.setAsideList, (_event, relative, expected) => wrapIpc(async () => {
    if (!enabled()) throw errorOf('disabled', 'Das neue Notizformat ist ausgeschaltet.')
    return { moved: await converter.setAsideList(await root(), relative, expected) }
  }))
  handle(CONVERT_CHANNELS.archives, () => wrapIpc(async () => converter.listArchives(await root())))
  handle(CONVERT_CHANNELS.policy, (_event, policy) => wrapIpc(async () => {
    // "unknown": the renderer could not ask the server (offline, signed out). The last known policy stays.
    if (policy?.unknown === true) return { ok: true, kept: true }
    const excluded = Array.isArray(policy?.excluded) ? policy.excluded.filter((value) => typeof value === 'string' && value.length <= 1024).map((value) => value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')).slice(0, 10_000) : []
    const next = { archives: policy?.archives === true, excluded }
    newNotePolicies.set(path.resolve(await root()), next)
    await host.onNewNotePolicy?.(next)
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
  newNotePolicyFor,
  scanVault,
}
