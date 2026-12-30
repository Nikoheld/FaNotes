'use strict'

const path = require('node:path')
const { companionNotePath } = require('./famd.cjs')
const { changedName, originalName } = require('./windowsNames.mjs')

const lowerName = (name) => String(name).normalize('NFC').toLocaleLowerCase('de-DE')

const extensionOf = (name) => path.extname(String(name || '').replace(/\\/gu, '/')).toLocaleLowerCase('en-US')

/**
 * The other files of this note. A `.famd` belongs to `.md` or `.markdown`
 * prose. A prose note or a PDF belongs to one `.famd`.
 */
const companionPaths = (relativePath) => {
  const extension = extensionOf(relativePath)
  if (extension === '.famd') return ['.md', '.markdown'].map((prose) => companionNotePath(relativePath, prose))
  if (extension === '.md' || extension === '.markdown' || extension === '.pdf') return [companionNotePath(relativePath, '.famd')]
  return []
}

/** A `.famd` next to prose or a PDF is that note's companion, not a second document. */
const famdSiblingPaths = (relativePath) => {
  if (extensionOf(relativePath) !== '.famd') return []
  return ['.md', '.markdown', '.pdf'].map((extension) => companionNotePath(relativePath, extension))
}

const numberedName = (name, number) => {
  if (number === 1) return name
  return changedName(name, (whole) => {
    const extension = path.extname(whole)
    const stem = extension ? whole.slice(0, -extension.length) : whole
    return `${stem} ${number}${extension}`
  })
}

/**
 * Basenames a rename of `currentName` to `candidateName` would also write.
 * The companion keeps its own extension, so `.markdown` stays `.markdown`.
 */
const companionDestinationNames = (currentName, candidateName) => (
  companionPaths(currentName).map((source) => path.basename(companionNotePath(candidateName, extensionOf(source))))
)

/**
 * True when the candidate would land on a companion that is not this note's.
 * `occupied` and `ownNames` are NFC lowercase basenames. `ownNames` is set
 * only for a rename in the same folder, where this note's companion is
 * already in the directory and will move with it.
 * POSIX rename replaces an existing file, so a taken companion is data loss.
 */
const companionNameTaken = (currentName, candidateName, occupied, ownNames = null) => (
  companionDestinationNames(currentName, candidateName).some((base) => {
    return nameTaken(base, occupied) && !(ownNames && ownNames.has(lowerName(base)))
  })
)

/** Two names of one entry on the other devices (`Plan~2.md` and `.fnw-Plan～2.md`) are the same name. `occupied` holds both spellings (`withOriginalNames`). */
const nameTaken = (name, occupied) => occupied.has(lowerName(name)) || occupied.has(lowerName(originalName(name)))

/**
 * Adds the names the other devices know. `own`: this note's companions, which move along with it. Their original name is
 * not taken, unless another file has it.
 */
const withOriginalNames = (names, own = null) => {
  for (const name of [...names]) if (!own?.has(name)) names.add(lowerName(originalName(name)))
  return names
}

const firstFreeName = (desiredName, occupied, taken = () => false) => {
  for (let number = 1; number <= 10000; number += 1) {
    const candidate = numberedName(desiredName, number)
    if (nameTaken(candidate, occupied)) continue
    if (taken(candidate)) continue
    return candidate
  }
  throw new Error('Es konnte kein eindeutiger Name erzeugt werden.')
}

/**
 * True when a new prose note or PDF called `candidateName` would share its `.famd` with a note that is
 * already there: its own `.famd`, or a prose note / PDF with the same stem. `occupied` holds NFC
 * lowercase basenames.
 */
const stemGroupTaken = (candidateName, occupied) => {
  const extension = extensionOf(candidateName)
  if (!['.md', '.markdown', '.pdf'].includes(extension)) return false
  const stem = String(candidateName).slice(0, -extension.length)
  return ['.famd', '.md', '.markdown', '.pdf']
    .filter((other) => other !== extension)
    .some((other) => nameTaken(`${stem}${other}`, occupied))
}

/**
 * True when renaming or moving a note or PDF called `currentName` to `candidateName` must pick another
 * name: it would land on a foreign companion, or share its `.famd` with a prose note / PDF of the same
 * stem that is already there (ink of two documents would mix). `ownNames` is the set of this note's own
 * companion basenames that sit in the target folder and move along (rename in place); they never block.
 */
const entryNameBlocked = (currentName, candidateName, occupied, ownNames = null) => {
  if (companionNameTaken(currentName, candidateName, occupied, ownNames)) return true
  if (!ownNames || !ownNames.size) return stemGroupTaken(candidateName, occupied)
  const others = new Set([...occupied].filter((name) => !ownNames.has(name)))
  return stemGroupTaken(candidateName, others)
}

module.exports = {
  entryNameBlocked,
  stemGroupTaken,
  companionDestinationNames,
  companionNameTaken,
  companionPaths,
  famdSiblingPaths,
  firstFreeName,
  nameTaken,
  withOriginalNames,
  lowerName,
  numberedName,
}
