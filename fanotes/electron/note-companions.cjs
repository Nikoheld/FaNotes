'use strict'

const path = require('node:path')
const { companionNotePath } = require('./famd.cjs')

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
  const extension = path.extname(name)
  const stem = extension ? name.slice(0, -extension.length) : name
  return `${stem} ${number}${extension}`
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
    const key = lowerName(base)
    return occupied.has(key) && !(ownNames && ownNames.has(key))
  })
)

const firstFreeName = (desiredName, occupied, taken = () => false) => {
  for (let number = 1; number <= 10000; number += 1) {
    const candidate = numberedName(desiredName, number)
    if (occupied.has(lowerName(candidate))) continue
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
    .some((other) => occupied.has(lowerName(`${stem}${other}`)))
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
  lowerName,
  numberedName,
}
