'use strict'

const { hiddenEntry } = require('./windowsNames.mjs')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const STORY_FOLDER = /\.story$/iu

const toRelativePosix = (root, absolutePath) => path.relative(root, absolutePath).split(path.sep).join('/')

/** `standsAlone(famd, note, archiveBeside)`: handwriting that is not that of the note beside it stays in the list. */
async function omitFamdCompanions(entries, standsAlone = async () => false) {
  const notesByStem = new Map()
  const stemOf = (entry) => path.basename(entry.name, path.extname(entry.name)).normalize('NFC').toLocaleLowerCase('de-DE')
  const archives = []
  for (const entry of entries) {
    if (entry?.archivePath) archives.push(path.posix.basename(entry.archivePath).normalize('NFC').toLocaleLowerCase('de-DE'))
    if (entry?.kind === 'file' && (entry.extension === 'md' || entry.extension === 'markdown' || entry.extension === 'pdf')) {
      // A loose note counts before one in an archive: whose the file is, is asked of it.
      const known = notesByStem.get(stemOf(entry))
      if (!known || known.archivePath || !entry.archivePath) notesByStem.set(stemOf(entry), entry)
    }
  }
  const kept = []
  for (const entry of entries) {
    const stem = entry?.kind === 'file' && entry.extension === 'famd' ? stemOf(entry) : null
    const note = stem === null || entry.archivePath ? undefined : notesByStem.get(stem)
    if (note && !await standsAlone(entry.relativePath, note, archives.some((name) => name === `${stem}.fanote` || name.startsWith(`${stem} (`)))) {
      // The hidden companion carries the ink: its newer time is the note's "last changed" in the sorted tree.
      if (entry.modifiedAt && (!note.modifiedAt || Date.parse(entry.modifiedAt) > Date.parse(note.modifiedAt))) note.modifiedAt = entry.modifiedAt
    } else kept.push(entry)
  }
  return kept
}

function fileBirthIso(info) {
  const birth = info && info.birthtime
  if (!birth || typeof birth.getTime !== 'function') return ''
  const ms = birth.getTime()
  if (!Number.isFinite(ms)) return ''
  const year = new Date(ms).getUTCFullYear()
  if (year < 2000 || year > 2100) return ''
  return new Date(ms).toISOString()
}

function entryFromStat(root, absolutePath, info, children, color) {
  const extension = info.isFile() ? path.extname(absolutePath).slice(1).toLocaleLowerCase('en-US') : undefined
  const createdAt = fileBirthIso(info)
  return {
    name: path.basename(absolutePath),
    relativePath: toRelativePosix(root, absolutePath),
    kind: info.isDirectory() ? 'folder' : 'file',
    ...(extension ? { extension } : {}),
    modifiedAt: info.mtime.toISOString(),
    ...(createdAt ? { createdAt } : {}),
    size: info.isFile() ? info.size : undefined,
    ...(info.isDirectory() && color ? { color } : {}),
    ...(info.isDirectory() ? { children: children ?? [] } : {}),
  }
}

// One collator for the whole sort: String#localeCompare with options builds a new collator on every call.
const TREE_NAME_COLLATOR = new Intl.Collator('de', { numeric: true, sensitivity: 'base' })
function compareEntries(left, right) {
  if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1
  return TREE_NAME_COLLATOR.compare(left.name, right.name)
}


/**
 * What a failed subfolder walk means for the folder itself. A folder that vanished meanwhile is left out; one the
 * user may not read stays visible and empty, so one locked folder never takes the whole tree down. Other errors
 * end the full walk (an I/O fault should be seen) while the fast first-paint walk skips the folder as before.
 */
const unreadableFolder = (tolerateOthers) => (error) => {
  if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return []
  if (tolerateOthers) return null
  throw error
}

/**
 * The two vault tree walks. `readTreeDirectory` stats every entry (sizes, times); `readFastTreeDirectory` only lists
 * names for the first paint. Both follow the folder locations a user linked into a folder and never leave `containRoot`.
 */
function createTreeReader({ folderLocations, folderLocationMap, withTreeIoSlot, isListedTreeFile, isInsideRoot, mergeTreeEntries, mapFanoteTreeEntries, maxDepth, onLinkedListing = async () => {}, standsAlone }) {
  const MAX_TREE_DEPTH = maxDepth

  // containRoot: the real directory subfolders must stay inside (the vault, or the linked location the walk is in).
  // shallow: folders are listed without their children (the watcher re-reads one folder after a save).
  async function readTreeDirectory(root, directory, depth = 0, folderColors = new Map(), logicalDir = '', containRoot = root, shallow = false) {
    if (depth > MAX_TREE_DEPTH) return []
    const locationMap = folderLocationMap(root)
    const mapped = folderLocations.exactPaths(locationMap, logicalDir)
    const scanDirectories = mapped || [directory]
    const seen = new Set()
    const result = []
    for (const scan of scanDirectories) {
      let directoryEntries
      try {
        directoryEntries = await withTreeIoSlot(() => fsp.readdir(scan, { withFileTypes: true }))
      } catch (error) {
        if (!mapped) throw error
        continue
      }
      if (mapped) await onLinkedListing(scan, directoryEntries)
      const scanReal = mapped ? await withTreeIoSlot(() => fsp.realpath(scan)).catch(() => null) : containRoot
      if (mapped && !scanReal) continue
      // Every lstat of this directory starts at once (the shared I/O limiter keeps the real parallelism
      // bounded) instead of one await per entry, which dominated the scan on NAS and network vaults.
      // Files the tree never lists (the Dirent already says "file" and the extension is not shown) are not stat'ed.
      const statJobs = new Map()
      for (const directoryEntry of directoryEntries) {
        if (hiddenEntry(directoryEntry.name) || directoryEntry.isSymbolicLink()) continue
        if (seen.has(directoryEntry.name) && !directoryEntry.isDirectory()) continue
        if (directoryEntry.isFile() && !isListedTreeFile(directoryEntry.name, path.extname(directoryEntry.name).toLocaleLowerCase('en-US'))) continue
        const entryPath = path.join(scan, directoryEntry.name)
        statJobs.set(directoryEntry.name, withTreeIoSlot(() => fsp.lstat(entryPath)).catch(() => null))
      }
      for (const directoryEntry of directoryEntries) {
        if (hiddenEntry(directoryEntry.name) || directoryEntry.isSymbolicLink()) continue
        const duplicate = seen.has(directoryEntry.name)
        // Only folders can repeat across linked locations (merged below); a repeated file keeps the first.
        if (duplicate && !directoryEntry.isDirectory()) continue
        const statJob = statJobs.get(directoryEntry.name)
        if (!statJob) continue
        const absolutePath = path.join(scan, directoryEntry.name)
        const info = await statJob
        if (!info || info.isSymbolicLink()) continue
        const logicalChild = logicalDir ? `${logicalDir}/${directoryEntry.name}` : directoryEntry.name
        if (duplicate && !info.isDirectory()) continue
        if (info.isDirectory() && STORY_FOLDER.test(directoryEntry.name)) {
          if (duplicate) continue
          // A writing-mode project is one document in the tree.
          seen.add(directoryEntry.name)
          result.push({ name: directoryEntry.name, relativePath: logicalChild, kind: 'file', extension: 'story', modifiedAt: info.mtime.toISOString() })
          continue
        }
        if (info.isDirectory() && shallow) {
          const entry = entryFromStat(root, absolutePath, info, [], folderColors.get(logicalChild))
          entry.name = directoryEntry.name
          entry.relativePath = logicalChild
          const shallowLinked = folderLocations.exactPaths(locationMap, logicalChild)
          if (shallowLinked) entry.locations = shallowLinked
          seen.add(directoryEntry.name)
          result.push(entry)
          continue
        }
        if (info.isDirectory()) {
          const realDirectory = await withTreeIoSlot(() => fsp.realpath(absolutePath)).catch(() => null)
          if (!realDirectory || !isInsideRoot(scanReal, realDirectory)) continue
          const children = await readTreeDirectory(root, absolutePath, depth + 1, folderColors, logicalChild, scanReal).catch(unreadableFolder(false))
          if (!children) continue
          if (duplicate) {
            // Same folder name in another linked location: one logical folder with the children of both.
            const first = result.find((item) => item.kind === 'folder' && item.name === directoryEntry.name)
            if (first) first.children = mergeTreeEntries(first.children ?? [], children)
            continue
          }
          const entry = entryFromStat(root, absolutePath, info, children, folderColors.get(logicalChild))
          entry.name = directoryEntry.name
          entry.relativePath = logicalChild
          const linked = folderLocations.exactPaths(locationMap, logicalChild)
          if (linked) entry.locations = linked
          seen.add(directoryEntry.name)
          result.push(entry)
          continue
        }
        if (info.isFile() && isListedTreeFile(directoryEntry.name, path.extname(directoryEntry.name).toLocaleLowerCase('en-US'))) {
          const entry = entryFromStat(root, absolutePath, info)
          entry.name = directoryEntry.name
          entry.relativePath = logicalChild
          seen.add(directoryEntry.name)
          result.push(entry)
        }
      }
    }
    return (await omitFamdCompanions(await mapFanoteTreeEntries(result, (entry) => fanoteTreeAbsolute(scanDirectories, entry.name)), standsAlone)).sort(compareEntries)
  }

  /** Absolute path of an archive listed from one of a logical folder's directories. */
  function fanoteTreeAbsolute(scanDirectories, name) {
    if (scanDirectories.length === 1) return path.join(scanDirectories[0], name)
    return scanDirectories.map((directory) => path.join(directory, name)).find((candidate) => fs.existsSync(candidate)) ?? path.join(scanDirectories[0], name)
  }

  async function readFastTreeDirectory(root, directory, depth = 0, folderColors = new Map(), logicalDir = '', containRoot = root) {
    if (depth > MAX_TREE_DEPTH) return []
    const locationMap = folderLocationMap(root)
    const mapped = folderLocations.exactPaths(locationMap, logicalDir)
    const scanDirectories = mapped || [directory]
    const seen = new Set()
    const result = []
    for (const scan of scanDirectories) {
      let directoryEntries
      try {
        directoryEntries = await withTreeIoSlot(() => fsp.readdir(scan, { withFileTypes: true }))
      } catch (error) {
        if (!mapped) throw error
        continue
      }
      if (mapped) await onLinkedListing(scan, directoryEntries)
      const scanReal = mapped ? await withTreeIoSlot(() => fsp.realpath(scan)).catch(() => null) : containRoot
      if (mapped && !scanReal) continue
      for (const directoryEntry of directoryEntries) {
        if (hiddenEntry(directoryEntry.name) || directoryEntry.isSymbolicLink()) continue
        const duplicate = seen.has(directoryEntry.name)
        // Only plain folders can repeat across linked locations (merged below).
        if (duplicate && (!directoryEntry.isDirectory() || STORY_FOLDER.test(directoryEntry.name))) continue
        const absolutePath = path.join(scan, directoryEntry.name)
        const logicalChild = logicalDir ? `${logicalDir}/${directoryEntry.name}` : directoryEntry.name
        const extensionWithDot = path.extname(directoryEntry.name).toLocaleLowerCase('en-US')
        if (directoryEntry.isDirectory() && STORY_FOLDER.test(directoryEntry.name)) {
          seen.add(directoryEntry.name)
          result.push({ name: directoryEntry.name, relativePath: logicalChild, kind: 'file', extension: 'story' })
          continue
        }
        if (directoryEntry.isDirectory()) {
          const realDirectory = await withTreeIoSlot(() => fsp.realpath(absolutePath)).catch(() => null)
          if (!realDirectory || !isInsideRoot(scanReal, realDirectory)) continue
          const children = await readFastTreeDirectory(root, absolutePath, depth + 1, folderColors, logicalChild, scanReal).catch(unreadableFolder(true))
          if (!children) continue
          if (duplicate) {
            const first = result.find((item) => item.kind === 'folder' && item.name === directoryEntry.name)
            if (first) first.children = mergeTreeEntries(first.children ?? [], children)
            continue
          }
          const color = folderColors.get(logicalChild)
          const linked = folderLocations.exactPaths(locationMap, logicalChild)
          seen.add(directoryEntry.name)
          result.push({
            name: directoryEntry.name,
            relativePath: logicalChild,
            kind: 'folder',
            ...(color ? { color } : {}),
            ...(linked ? { locations: linked } : {}),
            children,
          })
          continue
        }
        if (directoryEntry.isFile() && isListedTreeFile(directoryEntry.name, extensionWithDot)) {
          seen.add(directoryEntry.name)
          result.push({
            name: directoryEntry.name,
            relativePath: logicalChild,
            kind: 'file',
            ...(extensionWithDot ? { extension: extensionWithDot.slice(1) } : {}),
          })
          continue
        }
        // A few network filesystems return DT_UNKNOWN. Preserve compatibility by
        // falling back to the full safe stat path only for those entries.
        if (!directoryEntry.isFile() && !directoryEntry.isDirectory()) {
          const info = await withTreeIoSlot(() => fsp.lstat(absolutePath)).catch(() => null)
          if (!info || info.isSymbolicLink()) continue
          if (info.isDirectory()) {
            const realDirectory = await withTreeIoSlot(() => fsp.realpath(absolutePath)).catch(() => null)
            if (!realDirectory || !isInsideRoot(scanReal, realDirectory)) continue
            const children = await readFastTreeDirectory(root, absolutePath, depth + 1, folderColors, logicalChild, scanReal).catch(unreadableFolder(true))
            if (!children) continue
            const entry = entryFromStat(root, absolutePath, info, children, folderColors.get(logicalChild))
            entry.name = directoryEntry.name
            entry.relativePath = logicalChild
            const linked = folderLocations.exactPaths(locationMap, logicalChild)
            if (linked) entry.locations = linked
            seen.add(directoryEntry.name)
            result.push(entry)
          } else if (info.isFile() && isListedTreeFile(directoryEntry.name, extensionWithDot)) {
            const entry = entryFromStat(root, absolutePath, info)
            entry.name = directoryEntry.name
            entry.relativePath = logicalChild
            seen.add(directoryEntry.name)
            result.push(entry)
          }
        }
      }
    }
    return (await omitFamdCompanions(await mapFanoteTreeEntries(result, (entry) => fanoteTreeAbsolute(scanDirectories, entry.name)), standsAlone)).sort(compareEntries)
  }

  return { readFastTreeDirectory, readTreeDirectory }
}

module.exports = { STORY_FOLDER, compareEntries, createTreeReader, entryFromStat, fileBirthIso, omitFamdCompanions }
