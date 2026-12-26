/**
 * Which strokes the undo steps of a page belong to. The steps (`inkHistory`) name strokes by their place in the list. The tablet,
 * Kanti+ and older versions keep the field as it is when they add, erase or change strokes, and then the places name others. A
 * save leaves a mark of the page with the steps (`inkHistory.page`), and only a page that still has it takes them; steps without a
 * mark (stored by an older version) are not used either. Older versions do not look at the mark.
 */

const VERSION = 1

const scratch = new Float64Array(1)
const words = new Uint32Array(scratch.buffer)

const word = (state, value) => {
  state.a = Math.imul(state.a ^ value, 0x01000193)
  state.b = Math.imul((state.b + value) ^ (state.a >>> 7), 0x85ebca6b)
}
/** -0 is stored as 0, and what is no number is left out of a file. */
const number = (state, value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) { word(state, 0x9e3779b1); return }
  scratch[0] = value + 0
  word(state, words[0])
  word(state, words[1])
}
/** A coordinate as a file keeps it: within the page, in steps of 1/65535 (famdV2.mjs). */
const coordinate = (state, value) => word(state, typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(1, Math.max(0, value)) * 65535) : 0)
const text = (state, value) => { for (let index = 0; index < value.length; index += 1) word(state, value.charCodeAt(index)) }

/** A stroke no page shows: the board leaves it out (readSavedInkStrokes), and every place after it is another one. */
const UNREADABLE = '-'
const readable = (stroke) => Boolean(stroke) && typeof stroke === 'object' && Array.isArray(stroke.points) && stroke.points.some((point) => point && typeof point === 'object')

/** The mark of one stroke: its samples and every other field. A packed one (famdPack.mjs) has to be expanded first. */
export const inkStrokeMark = (stroke) => {
  if (!readable(stroke)) return UNREADABLE
  const state = { a: 0x811c9dc5, b: 0x01000193 }
  for (const point of stroke.points) {
    coordinate(state, point?.x)
    coordinate(state, point?.y)
    number(state, point?.pressure)
    number(state, point?.t)
    number(state, point?.tiltX)
    number(state, point?.tiltY)
  }
  const rest = {}
  for (const key of Object.keys(stroke)) if (key !== 'points') rest[key] = stroke[key]
  text(state, JSON.stringify(rest))
  return `${(state.a >>> 0).toString(36)}.${(state.b >>> 0).toString(36)}`
}

/**
 * The mark of a page: how many strokes, which, in which order, and the page their places (and those of erased ones) count on.
 * Empty, and so never a match, with a stroke that cannot be read.
 */
export const inkPageMark = (ink, strokeMark = inkStrokeMark) => {
  const strokes = Array.isArray(ink?.strokes) ? ink.strokes : []
  const state = { a: 0x811c9dc5, b: 0x01000193 }
  for (const key of ['sourceWidth', 'sourceHeight', 'sourceOriginX', 'sourceOriginY']) number(state, ink?.[key] ?? 0)
  for (let index = 0; index < strokes.length; index += 1) {
    const mark = strokeMark(strokes[index], index)
    if (mark === UNREADABLE) return ''
    text(state, `${mark};`)
  }
  return `${VERSION}:${strokes.length}:${(state.a >>> 0).toString(36)}.${(state.b >>> 0).toString(36)}`
}

const hasHistory = (ink) => Boolean(ink && typeof ink === 'object' && ink.inkHistory && typeof ink.inkHistory === 'object')

/** Whether the undo steps of a stored page belong to the strokes it has now. */
export const inkHistoryFits = (ink, strokeMark = inkStrokeMark) => {
  if (!hasHistory(ink)) return false
  const mark = ink.inkHistory.page
  const count = Array.isArray(ink.strokes) ? ink.strokes.length : 0
  // Another number of strokes, or no mark: nothing has to be read.
  return typeof mark === 'string' && mark.startsWith(`${VERSION}:${count}:`) && mark === inkPageMark(ink, strokeMark)
}

/** The page with its steps marked as belonging to its strokes; for whoever changed both together. */
export const withInkHistoryMark = (ink, strokeMark = inkStrokeMark) => (
  hasHistory(ink) ? { ...ink, inkHistory: { ...ink.inkHistory, page: inkPageMark(ink, strokeMark) } } : ink
)

/**
 * The undo steps a stored page may use: its own, or none when they belong to other strokes. A page without strokes keeps one
 * step that restores nothing: it says that the page was emptied on purpose (ink-save-guard.cjs).
 */
export const fittingInkHistory = (ink, strokeMark = inkStrokeMark) => {
  if (!hasHistory(ink)) return null
  if (inkHistoryFits(ink, strokeMark)) return ink.inkHistory
  const { undo, redo } = ink.inkHistory
  return !ink.strokes?.length && (undo?.length || redo?.length) ? { extras: [], undo: [[]], redo: [] } : null
}

/** The page with only the steps it may use: before anything counts on their places. */
export const withFittingInkHistory = (ink) => {
  if (!hasHistory(ink)) return ink
  const history = fittingInkHistory(ink)
  if (history === ink.inkHistory) return ink
  const { inkHistory: _history, ...rest } = ink
  return history ? { ...rest, inkHistory: history } : rest
}
