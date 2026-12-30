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
 *  - `unsure`: nobody can say (yet), and the page is not written. A newer version of the same note must not count as another one.
 *
 * A stroke that is on both pages proves nothing, it can have been copied from one note into the other. On the same spot of
 * both it only keeps them from being called two notes.
 */
const INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const ALL_INK_MARKERS = /<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->/gu
const digest = (data) => createHash('sha256').update(data).digest('hex')
/** The text itself is only wanted for a copy of the note; of a very long one the digest is enough. */
const TEXT_KEPT = 200_000

/** The text below its title. A new note is made with its name as the title, and two notes of one name have the same one. */
const belowTitle = (text) => text.replace(/^#(?:[ \t][^\n]*)?(?:\n|$)/u, '').trim()
const endsOf = (text) => [digest(text.slice(0, 1000)), digest(text.slice(-1000))]
const inkMarkOf = (source) => INK_MARKER.exec(source)?.[1] ?? null

/** What `source` says of its note: the text without the marks the app adds. `blank`: there is no word in it but the title. */
const proseFacts = (source) => {
  const text = stripFamdPayload(source).replace(ALL_INK_MARKERS, '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').trim()
  return { marker: inkMarkOf(source), blank: !belowTitle(text), digest: digest(text), ...(text.length <= TEXT_KEPT ? { text } : { ends: endsOf(text) }) }
}

/** Of a PDF its size and both ends: they hold its own ids and the table of its pages, and a large file is not read for this. */
const PDF_END = 64 * 1024
async function pdfFacts(handle, size) {
  const part = async (position, length) => { const buffer = Buffer.alloc(length); const { bytesRead } = await handle.read(buffer, 0, length, position); return buffer.subarray(0, bytesRead) }
  const head = await part(0, Math.min(size, PDF_END))
  const tail = await part(Math.max(0, size - PDF_END), Math.min(size, PDF_END))
  // Written on by another program, a PDF keeps its first id, and mostly also all of its bytes before what is new.
  const id = /\/ID\s*\[\s*<([0-9A-Fa-f]{8,128})>/u
  return { stamp: `${size}:${digest(Buffer.concat([head, tail]))}`, head: digest(head), docId: (id.exec(tail.toString('latin1')) ?? id.exec(head.toString('latin1')))?.[1].toLowerCase() ?? null }
}

const fileFacts = (target, info) => ({ target, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs })

/** Nothing but the note itself has these: its very file, the date of its archive, its mark. */
const proven = (one, now) => Boolean((one.file && now.file && one.file.target === now.file.target && sameFileIdentity(one.file, now.file))
  || (one.made && one.made === now.made)
  || (one.marker && one.marker === now.marker))
/** The same content. Two notes without a word in them prove nothing by that. */
const alike = (one, now) => Boolean((one.stamp && one.stamp === now.stamp) || (one.digest && !one.blank && one.digest === now.digest))
const sameNote = (one, now) => Boolean(one && now && (proven(one, now) || alike(one, now)))

/** Whether `now` can be `one` after an edit: most of it is still there. Only for a note that is on the screen meanwhile. */
function editOf(one, now) {
  if (one.stamp || now.stamp) return Boolean((one.docId && one.docId === now.docId) || (one.head && one.head === now.head))
  if (one.blank || one.digest === now.digest) return true
  if (now.blank) return false
  if (one.text === undefined || now.text === undefined) {
    const [before, after] = [one, now].map((note) => note.ends ?? endsOf(note.text ?? ''))
    return before.some((end, at) => end === after[at])
  }
  const [before, after] = [belowTitle(one.text), belowTitle(now.text)]
  const shorter = Math.min(before.length, after.length)
  let start = 0, end = 0
  while (start < shorter && before[start] === after[start]) start += 1
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end += 1
  if (start + end >= shorter / 2) return true
  const lines = (text) => new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))
  const [had, has] = [lines(before), lines(after)]
  return [...had].filter((line) => has.has(line)).length >= Math.min(had.size, has.size) / 2
}

/**
 * `page`: what is known of the page the strokes come from: `{ note, made, bare }` (`made`: when the page was begun, `bare`: the
 * note had no handwriting). `now`: `{ note, made, ink, inkMark }` as the files are (`inkMark`: the mark in the text of the
 * handwriting file), `sharedSpot`: asked only when nothing else is left.
 * `late`: nobody sees these strokes on that note now. On a board that is open `unsure` is no leave to write either: the window
 * takes in what the files have and asks again, and what nobody can say then goes the way of `other`.
 */
function judgeInk(page, now, { late = false, sharedSpot = () => true } = {}) {
  const [one, two] = [page.note, now.note]
  /** The handwriting there was begun at another time and has nothing in common with this one. */
  const foreign = () => Boolean(!page.bare && now.ink && page.made && now.made && page.made !== now.made && !sharedSpot())
  if (one && two) {
    const [certain, content] = [proven(one, two), alike(one, two)]
    // One PDF is handed to many people: then it is another one's copy of it. In an archive it has a date of its own.
    if (late && two.stamp && content && !(one.made && one.made === two.made) && foreign()) return 'other'
    // The files of a note come one after the other: the handwriting is another note's already, its text is still on its way.
    if (late && certain && one.marker && now.inkMark && one.marker !== now.inkMark && one.made === two.made && !one.made && foreign()) return 'unsure'
    if (certain) return 'same'
    // Notes made from one template have the same words. Their marks tell them apart.
    if (content) return !two.stamp && one.marker && two.marker && foreign() ? 'other' : 'same'
  }
  // A page keeps the moment it was begun on every device. A duplicate has it too: that one has a mark of its own.
  if (page.made && page.made === now.made) return one?.marker && two?.marker ? 'unsure' : 'same'
  if (!one || !two) return 'unsure'
  if (page.bare) return late ? 'other' : !now.ink && editOf(one, two) ? 'same' : 'unsure'
  return foreign() ? 'other' : 'unsure'
}

/** In the message as well, like NOTE_STALE: only that reaches the window. */
const ANOTHER_NOTE = 'ANOTHER_NOTE'
const anotherNoteError = (name) => Object.assign(new Error(`${ANOTHER_NOTE}: ${name} is not the note this handwriting was made on.`), { code: ANOTHER_NOTE })
/** NOTE_WAITS: something could not be read, or not yet. That says nothing about the note, and the save is tried again. */
const unsureNoteError = (name, code = 'NOTE_UNSURE') => Object.assign(new Error(`${code}: nobody can say${code === 'NOTE_UNSURE' ? '' : ' yet'} whether ${name} is the note this handwriting was made on.`), { code })

module.exports = { ANOTHER_NOTE, anotherNoteError, editOf, fileFacts, inkMarkOf, judgeInk, pdfFacts, proseFacts, sameNote, unsureNoteError }
