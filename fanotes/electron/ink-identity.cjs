'use strict'

const { createHash } = require('node:crypto')
const { sameFileIdentity } = require('./note-save-guard.cjs')
const { stripFamdPayload } = require('./famd.cjs')

/**
 * Whether the note that is found under a name is the one a page of handwriting was made on. A name says nothing about that: a
 * sync, a file manager or another program can put another note in its place while strokes still wait to be saved.
 *
 *  - `same`: something proves it, and the page is saved (what the file has besides is put together with it, ink-arrival.cjs);
 *  - `other`: nothing does, and the two differ in everything there is to compare. The page never goes into that file;
 *  - `unsure`: nobody can say (yet). A newer version of the same note must not count as another one.
 *
 * A stroke that is on both pages proves nothing, it can have been copied from one note into the other. On the same spot of
 * both it only keeps them from being called two notes.
 */
const INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const ALL_INK_MARKERS = /<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->/gu
const digest = (data) => createHash('sha256').update(data).digest('hex')
/** The text itself is only wanted for a copy of the note; of a very long one the digest is enough. */
const TEXT_KEPT = 200_000

/** What `source` says of its note: the text without the marks the app adds. */
const proseFacts = (source) => {
  const marker = INK_MARKER.exec(source)?.[1] ?? null
  const text = stripFamdPayload(source).replace(ALL_INK_MARKERS, '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').trim()
  return { marker, blank: !text, digest: digest(text), ...(text.length <= TEXT_KEPT ? { text } : {}) }
}

/** Of a PDF its size and both ends: they hold its own ids and the table of its pages, and a large file is not read for this. */
const PDF_END = 64 * 1024
async function pdfFacts(handle, size) {
  const part = async (position, length) => { const buffer = Buffer.alloc(length); const { bytesRead } = await handle.read(buffer, 0, length, position); return buffer.subarray(0, bytesRead) }
  const head = await part(0, Math.min(size, PDF_END))
  const tail = await part(Math.max(0, size - PDF_END), Math.min(size, PDF_END))
  return { stamp: `${size}:${digest(Buffer.concat([head, tail]))}` }
}

const fileFacts = (target, info) => ({ target, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs })

/** `one` and `now` are the same note. Two notes without a word in them prove nothing by that. */
const sameNote = (one, now) => Boolean(one && now && (
  (one.file && now.file && one.file.target === now.file.target && sameFileIdentity(one.file, now.file))
  || (one.made && one.made === now.made)
  || (one.marker && one.marker === now.marker)
  || (one.stamp && one.stamp === now.stamp)
  || (one.digest && !one.blank && one.digest === now.digest)
))

/**
 * `page`: what is known of the page the strokes come from: `{ note, made, bare }` (`made`: when the page was begun, `bare`: the
 * note had no handwriting). `now`: `{ note, made, ink }` as the files are, `sharedSpot`: asked only when nothing else is left.
 * `late`: nobody sees these strokes on that note now. A page that is open shows what is there, and a first page joins it.
 */
function judgeInk(page, now, { late = false, sharedSpot = () => true } = {}) {
  if (sameNote(page.note, now.note)) {
    // One PDF is handed to many people: with handwriting that was begun at another time and shares nothing with this one, it is
    // another one's copy of it. In an archive it has a date of its own.
    const theirs = late && now.note.stamp && page.note.made === now.note.made && !page.note.made && !page.bare && now.ink && page.made && now.made && page.made !== now.made
    return theirs && !sharedSpot() ? 'other' : 'same'
  }
  // A page keeps the moment it was begun on every device. A duplicate has it too: that one has a mark of its own.
  if (page.made && page.made === now.made) return page.note?.marker && now.note?.marker ? 'unsure' : 'same'
  if (page.bare && !late) return 'same'
  if (!page.note || !now.note) return 'unsure'
  if (page.bare) return 'other'
  if (!now.ink || !page.made || !now.made || sharedSpot()) return 'unsure'
  return 'other'
}

/** In the message as well, like NOTE_STALE: only that reaches the window. */
const ANOTHER_NOTE = 'ANOTHER_NOTE'
const anotherNoteError = (name) => Object.assign(new Error(`${ANOTHER_NOTE}: ${name} is not the note this handwriting was made on.`), { code: ANOTHER_NOTE })
const unsureNoteError = (name) => Object.assign(new Error(`NOTE_UNSURE: nobody can say yet whether ${name} is the note this handwriting was made on.`), { code: 'NOTE_UNSURE' })

module.exports = { ANOTHER_NOTE, anotherNoteError, fileFacts, judgeInk, pdfFacts, proseFacts, sameNote, unsureNoteError }
