'use strict'

const path = require('node:path')
const { FAMD_ASYNC_CHARS, parseFamd, stripFamdPayload } = require('./famd.cjs')
const { blockGoes } = require('./famdBlock.mjs')
const { losesMuch } = require('./note-history.cjs')

/**
 * An older `.md` holds handwriting, boxes or marks inside, and nothing else may hold them. True when the text of the sync comes
 * without some of it: another device wrote only the text (the web app did, also after a look at the note) or an older page, or the
 * tablet moved the page into a `.famd`, which is a file of its own and may not be here yet. Also when one of the two cannot be read.
 */
const dropsBlock = (before, after) => blockGoes(before, after, { parseFamd, stripFamdPayload })

/**
 * Keeps the loose note a sync write is about to replace in the version history: at the usual pace, at once when much of it goes
 * (`losesMuch`), and always when something of the block inside a `.md` goes. That last one is no best effort: when it cannot be
 * kept (or the file cannot be read to tell), the write is refused like one over a note that changed, and the sync tries again.
 * `read(path)`: the text of the file, null without one. `snapshot(path, { force, strict })`: `snapshotNoteHistory`.
 * `dropsBlockOffThread`: `dropsBlock` in a worker, for large notes; without an answer the version is kept.
 */
const createKeepBeforeSync = ({ read, snapshot, dropsBlockOffThread = null }) => async (relativePath, next = null) => {
  const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
  if (!['.md', '.markdown', '.famd'].includes(extension)) return
  const refuse = (error) => { throw new Error(`SYNC_STALE: ${relativePath} could not be kept before it is replaced.`, { cause: error }) }
  const after = next ? Buffer.from(next).toString('utf8') : null
  const here = after === null ? null : await read(relativePath).catch((error) => (extension === '.famd' ? null : refuse(error)))
  const mayHold = extension !== '.famd' && typeof here === 'string' && here !== after && here.includes('fanotes-famd')
  const large = mayHold && dropsBlockOffThread && here.length + after.length >= FAMD_ASYNC_CHARS
  const goes = mayHold && (large ? await dropsBlockOffThread(here, after).catch(() => true) : dropsBlock(here, after))
  const kept = snapshot(relativePath, { force: goes || (typeof here === 'string' && losesMuch(here, after)), strict: goes })
  await (goes ? kept.catch(refuse) : kept)
}

module.exports = { createKeepBeforeSync, dropsBlock }
