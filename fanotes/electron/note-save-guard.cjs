'use strict'

// A text save from the window carries the versions of the note it was made from (fingerprints, see noteTextMark.mjs).
// The file must still hold one of them when the save is written; another version (the sync merged another device's
// edit into it, a working copy was reloaded) refuses the save with NOTE_STALE, and the window merges and saves again.

const path = require('node:path')

/** Same file, unchanged: inode, size and modification time (fs.Stats or the like). */
const sameFileIdentity = (left, right) => Boolean(left && right && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs)

const staleNoteError = (target) => Object.assign(new Error(`NOTE_STALE: ${path.basename(String(target))} holds a version the window has not seen.`), { code: 'NOTE_STALE' })

/** The `expect` list of a save request (at most 16 strings), or null for a save without a guard. */
const expectedVersions = (guard) => (Array.isArray(guard?.expect) ? guard.expect.filter((mark) => typeof mark === 'string').slice(0, 16) : null)

module.exports = { expectedVersions, sameFileIdentity, staleNoteError }
