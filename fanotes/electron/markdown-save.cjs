'use strict'

// The text a `.md` / `.markdown` note save puts on disk. Pure, so a large note is composed in the famd worker and
// the main thread (which also forwards pen and key input) does not stall on every autosave (QA D-36).

const {
  famdEncodingForSave,
  famdLooksStored,
  inkHasMarks,
  parseFamd,
  serializeFamd,
  stripFamdPayload,
  worksheetIdsFromMarkdown,
} = require('./famd.cjs')
const { applyLineEnding, detectLineEnding, hasBom, toLf } = require('./line-endings.cjs')
const { heldVersion } = require('./note-save-guard.cjs')

/**
 * `existingMd` is the file as it is now (null when it is new), `content` what the editor sends.
 * A legacy note that embeds handwriting keeps it when the incoming text carries none; otherwise the visible text is
 * written with the file's own line ending and byte order mark.
 * `untouched`: nobody edited this text, the save is there for the page statistics. While the file holds that version it stays as
 * it is, to the last byte: blank lines at its end, mixed line endings and a missing last one are not this save's to tidy up.
 */
function composeMarkdownSave(existingMd, content, now = new Date(), untouched = false) {
  if (untouched && typeof existingMd === 'string' && !inkHasMarks(incomingPayload(content)) && heldVersion(existingMd) === heldVersion(content)) return existingMd
  const markdownBody = stripFamdPayload(content)
  if (existingMd && famdLooksStored(existingMd)) {
    const parsedExisting = parseFamd(existingMd)
    if (inkHasMarks(parsedExisting.payload) && !inkHasMarks(incomingPayload(content))) {
      if (!parsedExisting.payload) throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
      const textChanged = markdownBody !== stripFamdPayload(parsedExisting.markdown || '')
      return serializeFamd(markdownBody, {
        ...parsedExisting.payload,
        updatedAt: textChanged ? now.toISOString() : (parsedExisting.payload.updatedAt || now.toISOString()),
        worksheets: worksheetIdsFromMarkdown(markdownBody),
      }, famdEncodingForSave(existingMd))
    }
  }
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
