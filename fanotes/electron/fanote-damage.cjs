'use strict'

// What a power cut leaves of a working copy (fanote-sessions.cjs), told apart from edits.
//
// The files of a working copy are unpacked without syncing each one (hundreds of them would make opening slow), while
// session.json is synced. After a power cut or a forced restart such a file can be empty, short, zeroed in whole
// blocks or missing. Nothing is lost by that, because the archive still holds it, as long as the remains are not packed
// as an edit. Saves of the app are synced before they replace a file, so they never look like this.
//
// A file only counts as lost when it holds no byte that its original does not hold as well (or nothing but zeros).

const { ENTRY } = require('./fanote-layout.cjs')

const BLOCK = 4096
const ZEROS = Buffer.alloc(64 * 1024)
const view = (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength)

/** Empty, or nothing but zero bytes. */
const isBlank = (data) => {
  const bytes = view(data)
  for (let at = 0; at < bytes.length; at += ZEROS.length) {
    const part = bytes.subarray(at, at + ZEROS.length)
    if (part.compare(ZEROS, 0, part.length) !== 0) return false
  }
  return true
}

/** Entries the app never leaves blank: without ink, note.famd is still a page; a removed picture is deleted. */
const neverBlank = (name) => [ENTRY.noteFamd, ENTRY.sidePages, ENTRY.documentPdf, ENTRY.preview].includes(name)
  || name.startsWith('pictures/') || name.startsWith('assets/')

/** Whether `data` is nothing but what is left of `original`: its beginning, or the whole, with blocks of it zeroed. */
const remainsOf = (data, original) => {
  const left = view(data)
  const right = view(original)
  if (left.length > right.length) return false
  for (let at = 0; at < left.length; at += BLOCK) {
    const part = left.subarray(at, at + BLOCK)
    if (part.compare(right, at, at + part.length) === 0) continue
    let same = 0
    while (part[same] === right[at + same]) same += 1
    if (!isBlank(part.subarray(same))) return false
  }
  return true
}

/** The very file that was unpacked: a save replaces it, so a saved file has another inode or a later time. */
const isUnpacked = (file, unpacked) => Boolean(file && unpacked) && file.ino === unpacked.ino && file.mtimeMs <= unpacked.mtimeMs

/**
 * What an entry that is not the one the note was opened with is: 'edit', 'lost' (by a power cut) or 'unclear'.
 *  data      its bytes, or null when the file is missing
 *  current   { size, mtimeMs, ino } of the file
 *  recorded  the same from session.json, or undefined when it does not list the file
 *  unpacked  the same from when this session unpacked the file itself, without syncing it; undefined for any other file
 *  original  async: the bytes the entry was opened with, or null
 * Only a file nobody saved since it was unpacked can be lost. Everything else is an edit, whatever it looks like: a
 * picture with blocks of zeros, text cut short by an undo, or statistics the last pack did not write.
 */
const judgeEntry = async ({ name, data, current, recorded, unpacked, original }) => {
  if (!data) return isUnpacked(recorded, unpacked) ? 'lost' : 'edit'
  if (neverBlank(name) && isBlank(data)) return 'lost'
  if (!isUnpacked(current, unpacked)) return 'edit'
  const source = await original()
  return isBlank(data) || (source && remainsOf(data, source)) ? 'lost' : 'unclear'
}

module.exports = { isBlank, judgeEntry, remainsOf }
