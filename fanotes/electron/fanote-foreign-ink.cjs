'use strict'

/**
 * Whether a loose `X.famd` is the handwriting of the typed note `X`, for the app that shows and writes it
 * (docs/FANOTE_FORMAT.md 11.6). The importer decides (`foreignCompanion`): what it lists as unclear must not be shown with
 * the note, and above all not written. A save, the page statistics alone, puts the note's text into the file, and the next
 * import would take it for this note's handwriting.
 *
 * `createForeignInk({ find, statOf, readText, looseMayWait, decide, now })`:
 *   find(relative)             { root, target } of the file on the disk itself, or null
 *   statOf(target), readText(target)
 *   looseMayWait()             whether loose notes are imported at all (else a loose note keeps its companion, as ever)
 *   decide(root, famd)         importer.foreignCompanion
 * Nothing is guessed: when the drive does not answer, the error goes to whoever asks.
 */

const { companionNotePath } = require('./famd.cjs')
const { hasTypedText } = require('./fanote-import.cjs')

/** A "no" can end without a change of the file: the PDF came, a record can be read again. */
const LOOK_AGAIN_MS = 10_000
const MOST_KEPT = 2000

const createForeignInk = ({ find, readText, statOf, looseMayWait, decide, now = () => Date.now() }) => {
  /** `root NUL famd` -> { signature, foreign, at }. */
  const known = new Map()
  const asking = new Map()
  const keyOf = (root, famd) => `${root}\0${famd}`
  const signatureOf = (info) => `${info.mtimeMs}:${info.size}`

  const look = async (notePath, famd, file, key, signature, text) => {
    let foreign = false
    if (await find(notePath)) {
      // Loose itself: only handwriting on a PDF is not the note's, and that says so or has no text of the note in it.
      const written = looseMayWait() ? text ?? await readText(file.target) : null
      foreign = written !== null && (written.includes('"pdfFrame"') || written.includes('"pdfLayout"') || !hasTypedText(written)) && await decide(file.root, famd)
    } else foreign = await decide(file.root, famd)
    known.delete(key)
    known.set(key, { signature, foreign, at: now() })
    while (known.size > MOST_KEPT) known.delete(known.keys().next().value)
    return foreign
  }

  /** `text`: what the caller has read of the file already. */
  const isForeign = async (notePath, text = null) => {
    if (!/\.(?:md|markdown)$/iu.test(notePath)) return false
    const famd = companionNotePath(notePath, '.famd')
    const file = await find(famd)
    if (!file) return false
    const signature = signatureOf(await statOf(file.target))
    const key = keyOf(file.root, famd)
    const last = known.get(key)
    if (last?.signature === signature && (!last.foreign || now() - last.at < LOOK_AGAIN_MS)) return last.foreign
    const id = `${key}\0${notePath}\0${signature}`
    if (!asking.has(id)) asking.set(id, look(notePath, famd, file, key, signature, text).finally(() => asking.delete(id)))
    return asking.get(id)
  }

  /** After a save of the app into the note's own file: it stays that note's, also while its text is only half saved. */
  const wrote = async (notePath) => {
    const famd = companionNotePath(notePath, '.famd')
    const file = await find(famd)
    const last = file && known.get(keyOf(file.root, famd))
    if (last && !last.foreign) last.signature = signatureOf(await statOf(file.target))
  }

  return { isForeign, wrote }
}

module.exports = { createForeignInk }
