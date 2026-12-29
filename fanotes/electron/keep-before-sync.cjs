'use strict'

const path = require('node:path')
const { famdLooksStored, inkHasMarks, parseFamd } = require('./famd.cjs')
const { losesMuch } = require('./note-history.cjs')

const inkInside = (text) => {
  if (!famdLooksStored(text)) return false
  try { return inkHasMarks(parseFamd(text).payload?.ink) } catch { return false }
}

/**
 * An older `.md` holds its handwriting inside, and nothing else may hold it. True when the text of the sync comes without any:
 * another device wrote only the text (the web app did, also after a look at the note), or the tablet moved the page into a `.famd`,
 * which is a file of its own and may not be here yet.
 */
const dropsInkInside = (before, after) => inkInside(before) && !inkInside(after)

/**
 * Keeps the loose note a sync write is about to replace in the version history: at the usual pace, at once when much of it goes
 * (`losesMuch`), and always when the handwriting inside a `.md` goes. That last one is no best effort: when it cannot be
 * kept (or the file cannot be read to tell), the write is refused like one over a note that changed, and the sync tries again.
 * `read(path)`: the text of the file, null without one. `snapshot(path, { force, strict })`: `snapshotNoteHistory`.
 */
const createKeepBeforeSync = ({ read, snapshot }) => async (relativePath, next = null) => {
  const extension = path.extname(relativePath).toLocaleLowerCase('en-US')
  if (!['.md', '.markdown', '.famd'].includes(extension)) return
  const refuse = (error) => { throw new Error(`SYNC_STALE: ${relativePath} could not be kept before it is replaced.`, { cause: error }) }
  const after = next ? Buffer.from(next).toString('utf8') : null
  const here = after === null ? null : await read(relativePath).catch((error) => (extension === '.famd' ? null : refuse(error)))
  const inkGoes = extension !== '.famd' && typeof here === 'string' && dropsInkInside(here, after)
  const kept = snapshot(relativePath, { force: inkGoes || (typeof here === 'string' && losesMuch(here, after)), strict: inkGoes })
  await (inkGoes ? kept.catch(refuse) : kept)
}

module.exports = { createKeepBeforeSync, dropsInkInside }
