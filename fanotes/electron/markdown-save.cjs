'use strict'

// The text a `.md` / `.markdown` note save puts on disk. Pure, so a large note is composed in the famd worker and
// the main thread (which also forwards pen and key input) does not stall on every autosave (QA D-36).

const { famdLooksStored, inkHasMarks, parseFamd, stripFamdPayload } = require('./famd.cjs')
const { textBesideBlock } = require('./famdBlock.mjs')
const { applyLineEnding, detectLineEnding, hasBom, toLf } = require('./line-endings.cjs')
const { heldVersion } = require('./note-save-guard.cjs')

/**
 * `existingMd` is the file as it is now (null when it is new), `content` what the editor sends.
 * A legacy note that embeds handwriting, boxes or marks keeps them byte for byte, also when nobody can read them and when the text
 * comes with ink: that goes into the `.famd` beside it. The text is written with the file's own line ending and byte order mark.
 * `untouched`: nobody edited this text, the save is there for the page statistics. While the file holds that version it stays as
 * it is, to the last byte: blank lines at its end, mixed line endings and a missing last one are not this save's to tidy up.
 */
function composeMarkdownSave(existingMd, content, _now = undefined, untouched = false) {
  if (untouched && typeof existingMd === 'string' && !inkHasMarks(incomingPayload(content)) && heldVersion(existingMd) === heldVersion(content)) return existingMd
  const markdownBody = stripFamdPayload(content)
  const beside = existingMd ? textBesideBlock(existingMd, markdownBody, { parseFamd, stripFamdPayload }) : null
  if (beside !== null) return beside
  const lfBody = toLf(markdownBody)
  const lfText = lfBody.endsWith('\n') || lfBody.length === 0 ? lfBody : `${lfBody}\n`
  // Keep the ending the file already has (CRLF notes stay CRLF).
  let written = applyLineEnding(lfText, existingMd ? detectLineEnding(existingMd) : 'lf')
  // A note that began with a byte order mark keeps it.
  if (hasBom(existingMd)) written = `﻿${written}`
  return written
}

/** The famd payload embedded in `content`, or null; plain text is not parsed. */
function incomingPayload(content) {
  return famdLooksStored(content) ? parseFamd(content).payload : null
}

module.exports = { composeMarkdownSave, incomingPayload }
