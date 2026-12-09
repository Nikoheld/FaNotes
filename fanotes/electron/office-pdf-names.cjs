'use strict'

const keyOf = (name) => String(name).normalize('NFC').toLocaleLowerCase('de-DE')

/**
 * True when a legacy (plain `.pdf`) conversion result called `candidate` must pick another name: the
 * file, its `.famd`, or an archive note (`<stem>.fanote`, whose logical path is `<stem>.pdf`) is already
 * there. `occupied` holds NFC lowercase basenames. `stemGroupTaken` is passed in by the caller.
 */
const legacyOfficePdfNameTaken = (candidate, occupied, stemGroupTaken, fanoteExtension = '.fanote') => {
  const stem = String(candidate).slice(0, -'.pdf'.length)
  return occupied.has(keyOf(candidate))
    || occupied.has(keyOf(`${stem}.famd`))
    || occupied.has(keyOf(`${stem}${fanoteExtension}`))
    || stemGroupTaken(candidate, occupied)
}

/**
 * Relative paths a failed conversion removes again. The archive is only listed when this conversion
 * created the note as an archive; a legacy PDF never takes a same-stem `.fanote` (another note) along.
 */
const officePdfDiscardTargets = (pdfRelativePath, { archive = false, companionPath, fanoteExtension = '.fanote' }) => {
  const targets = []
  if (archive) targets.push(`${pdfRelativePath.slice(0, -'.pdf'.length)}${fanoteExtension}`)
  targets.push(pdfRelativePath, companionPath(pdfRelativePath, '.famd'))
  return targets
}

module.exports = { legacyOfficePdfNameTaken, officePdfDiscardTargets }
