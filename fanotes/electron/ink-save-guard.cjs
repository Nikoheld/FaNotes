'use strict'

/**
 * Which handwriting page a save may replace, and which one a note opens.
 *
 * A board whose stored page never loaded (still restoring, or unreadable)
 * holds an empty stroke list under the note's real ink id. Its save looked
 * like a real page and replaced a multi-megabyte drawing record and `.famd`
 * with a few hundred bytes. A deliberate empty page always leaves an undo or
 * redo step behind: an erase, `clear()`, and an undo each push one, and the
 * board saves them as `inkHistory`. An empty page without that step, over a
 * stored page that still has strokes, is refused.
 */
const { famdLooksStored, parseFamd } = require('./famd.cjs')
const { frameOf, pairStrokes, signature, stable } = require('./inkStrokeMatch.mjs')

/** A page that does not say its size. */
const UNIT = { w: 1000, h: 1000, ox: 0, oy: 0 }

// Collapsed sections park their strokes in `hidden`, and a collapsed section
// can hold collapsed subsections. A large drawing's save document omits those
// bodies, so this walk is what still sees the ink on disk.
const MAX_WALK_DEPTH = 24

/** Strokes anywhere on the page: live, in collapsed (sub)sections, packed (`famdPts`) or not. */
function pageHasStrokes(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > MAX_WALK_DEPTH) return false
  if (Array.isArray(value)) return value.some((item) => pageHasStrokes(item, depth + 1))
  if (typeof value.famdPts === 'string' && value.famdPts.length > 0) return true
  if (Array.isArray(value.points) && value.points.length > 0) return true
  if (Array.isArray(value.figurePaths) && value.figurePaths.length > 0) return true
  return pageHasStrokes(value.strokes, depth + 1)
    || pageHasStrokes(value.sections, depth + 1)
    || pageHasStrokes(value.hidden, depth + 1)
    || pageHasStrokes(value.ink, depth + 1)
}

/** The page saved at least one undo or redo step. */
function inkHistoryHasSteps(document) {
  const history = document && typeof document === 'object' ? document.inkHistory : null
  if (!history || typeof history !== 'object') return false
  return (Array.isArray(history.undo) && history.undo.length > 0)
    || (Array.isArray(history.redo) && history.redo.length > 0)
}

/** No strokes anywhere, and nothing that says they were removed on purpose. */
function isUnexplainedEmptyPage(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return false
  return !pageHasStrokes(document) && !inkHistoryHasSteps(document)
}

/** The drawing record's text holds strokes. A record that cannot be parsed counts as holding them. */
function recordTextHasInk(text) {
  if (typeof text !== 'string' || !text) return false
  try {
    return pageHasStrokes(JSON.parse(text))
  } catch {
    return true
  }
}

/** The `.famd` companion's text holds strokes. A companion that cannot be parsed counts as holding them. */
function companionTextHasInk(text) {
  if (typeof text !== 'string' || !text) return false
  try {
    const parsed = parseFamd(text, { unpack: false })
    if (!parsed.payload) return famdLooksStored(text)
    return pageHasStrokes(parsed.payload.ink)
  } catch {
    return true
  }
}

/**
 * True when this save must not be written. `recordText` and `companionText`
 * are the files on disk (null when missing); `undefined` means the file could
 * not be read (or was not read) and is kept. A large drawing is never a
 * skeleton, and its strokes are not in `document` (the worker sends only the
 * top-level fields).
 */
function refusesEmptyInkSave({ document, large, recordText, companionText }) {
  if (large === true || !isUnexplainedEmptyPage(document)) return false
  if (recordText === undefined || companionText === undefined) return true
  return recordTextHasInk(recordText) || companionTextHasInk(companionText)
}

/**
 * A note opens its `.famd` ink, unless that ink is an unexplained empty page:
 * then the drawing record under the same id is read, and used when it parses
 * and has strokes (`pageHasStrokes`). That is the state an empty save written
 * before the guard above left behind. A packed companion always has strokes.
 */
function companionInkNeedsRecord(loaded) {
  if (!loaded || !loaded.ink || typeof loaded.ink !== 'object') return false
  if (loaded.packedInk && loaded.packedInk.columns) return false
  return isUnexplainedEmptyPage(loaded.ink)
}

/** Every stroke of the page `one`, with those of folded sections, is on the page `other`. False in doubt. */
function holdsAllStrokes(other, one) {
  if (one === other) return true
  const list = (page) => (Array.isArray(page.strokes) ? page.strokes : [])
  const folded = (page) => stable((Array.isArray(page.sections) ? page.sections : []).map((section) => section?.hidden).filter((hidden) => pageHasStrokes(hidden)))
  if (folded(one) !== folded(other) && folded(one) !== '[]') return false
  const usable = (stroke) => Array.isArray(stroke?.points) && stroke.points.every((point) => point && typeof point === 'object')
  if (!list(one).every(usable) || !list(other).every(usable)) return false
  const [here, there] = [frameOf(one) ?? UNIT, frameOf(other) ?? UNIT]
  return pairStrokes(list(one), here, list(one).map((stroke) => signature(stroke)), list(other), there, list(other).map((stroke) => signature(stroke))).pairs.every((pair) => pair >= 0)
}

/**
 * The page a note has only in its drawing record: `ink` (the note's own file, null without a page) holds none, or an
 * unexplained empty one, and a record has strokes. `recordTexts`: the record in the vault's library and the copy the note's
 * archive took along, as far as they are there. The one with all strokes of the other counts, else the newer one, as in the
 * tablet app (InkCopies.pageFor). `left` then names the record with strokes of its own that is not shown.
 * Null when the note's own file decides or there is no record with strokes. Throws when one is there and cannot be read:
 * nobody knows then what the note has.
 */
function pageOnlyInRecords(ink, recordTexts) {
  if (ink && typeof ink === 'object' && !isUnexplainedEmptyPage(ink)) return null
  const pages = recordTexts.map((text, index) => ({ document: readRecord(text), index })).filter(({ document }) => document && pageHasStrokes(document))
  if (pages.length < 2 || recordTexts[pages[0].index] === recordTexts[pages[1].index]) return pages.length ? { ...pages[0], left: null } : null
  const whole = pages.find((page) => pages.every((other) => holdsAllStrokes(page.document, other.document)))
  if (whole) return { ...whole, left: null }
  const time = ({ document }) => Date.parse(document.updatedAt) || 0
  const [newer, older] = time(pages[1]) > time(pages[0]) ? [pages[1], pages[0]] : pages
  return { ...newer, left: older.index }
}

/** The record as a drawing, null without one (`recordText` null). Throws when it is damaged. */
function readRecord(recordText) {
  if (recordText === null) return null
  const document = JSON.parse(recordText)
  if (!document || typeof document !== 'object' || !Array.isArray(document.strokes)) throw new Error('drawing record damaged')
  return document
}

module.exports = {
  companionInkNeedsRecord,
  companionTextHasInk,
  holdsAllStrokes,
  inkHistoryHasSteps,
  isUnexplainedEmptyPage,
  pageHasStrokes,
  pageOnlyInRecords,
  readRecord,
  recordTextHasInk,
  refusesEmptyInkSave,
}
