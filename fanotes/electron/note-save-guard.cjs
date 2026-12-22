'use strict'

// A text save from the window carries the versions of the note it was made from (fingerprints, see noteTextMark.mjs).
// The file must still hold one of them when the save is written; another version (the sync merged another device's
// edit into it, a working copy was reloaded) refuses the save with NOTE_STALE, and the window merges and saves again.

const path = require('node:path')
const { stripFamdPayload } = require('./famd.cjs')
const { stripBom } = require('./line-endings.cjs')
const { noteTextFingerprint } = require('./noteTextMark.mjs')

/** Same file, unchanged: inode, size and modification time (fs.Stats or the like). */
const sameFileIdentity = (left, right) => Boolean(left && right && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs)

/**
 * Whether the file still is the one read. `since.bytes` (when it was read again for that, see `rewriteAsRead`) decides when only
 * its time or inode differ: some network drives report another one at every look.
 */
const unchangedFile = async (now, since, readBytes) => {
  if (sameFileIdentity(now, since)) return true
  if (!now || !since?.bytes || now.size !== since.size) return false
  return since.bytes.equals(await readBytes())
}

const staleNoteError = (target) => Object.assign(new Error(`NOTE_STALE: ${path.basename(String(target))} holds a version the window has not seen.`), { code: 'NOTE_STALE' })

/** The `expect` list of a save request (at most 16 strings), or null for a save without a guard. */
const expectedVersions = (guard) => (Array.isArray(guard?.expect) ? guard.expect.filter((mark) => typeof mark === 'string').slice(0, 16) : null)

/** The version (fingerprint) of the note text in a file's text: its ink and statistics payload do not count. */
const heldVersion = (source) => noteTextFingerprint(stripFamdPayload(stripBom(String(source ?? ''))))

/**
 * `source`, or NOTE_STALE when it (the file as the save just read it, to rewrite it) holds a version the save was not
 * made from. Checked on the text the save reads anyway (in the famd worker for a large note), so a guarded save costs
 * no extra read; the rename then checks that the file is still the one read (atomicWriteFile `unchangedSince`).
 */
const assertHeldVersion = (source, expect, target) => {
  if (expect && source && !expect.includes(heldVersion(source))) throw staleNoteError(target)
  return source
}

/** How often a rewrite starts again because the file was replaced meanwhile; after that the save fails and is repeated. */
const REWRITE_ATTEMPTS = 5

/**
 * Reads a file, changes a part of it and writes it back (statistics, text or text boxes beside the handwriting). The sync, or
 * a working copy that is reloaded, can replace the file between the two: written back all the same, the older handwriting
 * would count as "strokes deleted here" and be deleted on every device. So the write only happens on the file that was read
 * (`since`, for atomicWriteFile `unchangedSince`), and starts again from the new one otherwise.
 * `rewrite(since, attempt)` reads, composes and writes; it runs again from the start.
 * `stat(withBytes)`: from the second attempt on the file is known by its bytes as well, so a drive that only reports another
 * time or inode does not stop the save.
 */
async function rewriteAsRead(stat, rewrite) {
  for (let attempt = 1; ; attempt += 1) {
    const since = await stat(attempt > 1)
    try {
      return await rewrite(since, attempt)
    } catch (error) {
      if (error?.code !== 'NOTE_STALE' || attempt >= REWRITE_ATTEMPTS || sameFileIdentity(since, await stat())) throw error
    }
  }
}

module.exports = { assertHeldVersion, expectedVersions, heldVersion, rewriteAsRead, sameFileIdentity, staleNoteError, unchangedFile }
