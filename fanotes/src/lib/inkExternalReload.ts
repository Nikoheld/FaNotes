// An open page whose file changed under it (the other device through the sync, another program): which strokes are new.
// The board then keeps its model and its picture and takes only the strokes that were added at the end, instead of
// dropping the board and painting the whole page again. Anything else (a stroke removed, moved, recoloured, a new page
// size, another layer or section) is `replace`, and the caller loads the page as it always did.
// Both sides are raw saved strokes (the parsed drawing JSON, a packed page has `famdOpen` entries and one column list), so
// nothing here builds a point object.
import { drawnApart } from '../../electron/inkStrokeMatch.mjs'

const STRIDE = 6

export type RawStroke = Record<string, unknown> & { id?: unknown; points?: unknown; famdOpen?: unknown }
export type RawColumns = ArrayLike<number> | null | undefined

/** The fields of a saved page that are not its strokes: a difference in any of them means a reload. */
const IGNORED_PAGE_FIELDS: ReadonlySet<string> = new Set(['strokes', 'inkHistory', 'updatedAt', 'searchTranscript', 'transcriptUpdatedAt', 'transcriptMode', 'detectedRecognitionMode'])

export type ExternalInkPlan =
  | { kind: 'same' }
  | { kind: 'append'; /** Indexes into the incoming strokes, in order. */ add: number[]; points: number }
  | { kind: 'replace'; reason: string }

const scratch = new Float64Array(1)
const words = new Uint32Array(scratch.buffer)

/** Two 32-bit FNV-style sums over the doubles of one stroke: equal samples give equal sums, whatever the file's layout. */
const sum = () => ({ a: 0x811c9dc5, b: 0x01000193 })
const feed = (state: { a: number; b: number }, value: number) => {
  scratch[0] = value === value ? value : 0 // NaN (an absent field) and 0 are told apart by the presence word below
  state.a = Math.imul(state.a ^ words[0], 0x01000193)
  state.a = Math.imul(state.a ^ words[1], 0x01000193)
  state.b = Math.imul((state.b + words[0]) ^ (state.a >>> 7), 0x85ebca6b)
  state.b = Math.imul((state.b + words[1]) ^ (state.a >>> 11), 0xc2b2ae35)
}
const absent = (value: unknown) => typeof value !== 'number' || !Number.isFinite(value)

const pointCount = (stroke: RawStroke) => {
  const open = stroke.famdOpen as { n?: unknown } | undefined
  if (open && typeof open === 'object') return Number(open.n) || 0
  return Array.isArray(stroke.points) ? stroke.points.length : 0
}

/** The fingerprint of a stroke's samples (x, y, pressure, time, tilt) and of every other field. Null when it cannot be read. */
export const strokeFingerprint = (stroke: RawStroke, columns: RawColumns): string | null => {
  const state = sum()
  const open = stroke.famdOpen as { at?: unknown; n?: unknown; ptr?: unknown } | undefined
  let count = 0
  if (open && typeof open === 'object') {
    const at = Number(open.at)
    count = Number(open.n)
    if (!columns || !Number.isInteger(at) || at < 0 || !Number.isInteger(count) || count < 0 || (at + count) * STRIDE > columns.length) return null
    for (let index = at * STRIDE, end = (at + count) * STRIDE; index < end; index += 1) {
      const value = columns[index]
      feed(state, value)
      if (value !== value) state.a = Math.imul(state.a ^ 0x9e3779b1, 0x01000193)
    }
  } else if (Array.isArray(stroke.points)) {
    count = stroke.points.length
    for (const point of stroke.points as Array<Record<string, unknown> | null>) {
      if (!point || typeof point !== 'object') return null
      for (const key of ['x', 'y', 'pressure', 't', 'tiltX', 'tiltY']) {
        const value = point[key]
        if (absent(value)) { feed(state, 0); state.a = Math.imul(state.a ^ 0x9e3779b1, 0x01000193) } else feed(state, value as number)
      }
    }
  } else {
    return null
  }
  const rest: Record<string, unknown> = {}
  for (const key of Object.keys(stroke)) if (key !== 'points' && key !== 'famdOpen' && key !== 'famdPts') rest[key] = stroke[key]
  return `${count}:${state.a >>> 0}:${state.b >>> 0}:${JSON.stringify(rest)}`
}

const pageFieldsOf = (page: Record<string, unknown>, withoutBox = false) => {
  const rest: Record<string, unknown> = {}
  for (const key of Object.keys(page)) if (!IGNORED_PAGE_FIELDS.has(key) && !(withoutBox && BOX_FIELDS.has(key))) rest[key] = page[key]
  return JSON.stringify(rest)
}

/** Flat samples (x, y, pressure, time, tiltX, tiltY per point; NaN for an absent field) of a stroke, whatever its layout. */
const samplesOf = (stroke: RawStroke, columns: RawColumns): number[] | null => {
  const open = stroke.famdOpen as { at?: unknown; n?: unknown } | undefined
  const out: number[] = []
  if (open && typeof open === 'object') {
    const at = Number(open.at)
    const count = Number(open.n)
    if (!columns || !Number.isInteger(at) || at < 0 || !Number.isInteger(count) || count < 0 || (at + count) * STRIDE > columns.length) return null
    for (let index = at * STRIDE, end = (at + count) * STRIDE; index < end; index += 1) out.push(columns[index])
    return out
  }
  if (!Array.isArray(stroke.points)) return null
  for (const point of stroke.points as Array<Record<string, unknown> | null>) {
    if (!point || typeof point !== 'object') return null
    for (const key of ['x', 'y', 'pressure', 't', 'tiltX', 'tiltY']) out.push(absent(point[key]) ? Number.NaN : (point[key] as number))
  }
  return out
}

/**
 * What saving a page rounds: the page box is whole pixels (at most half a pixel from what was measured) and the positions
 * move with it. A position is the same within half a pixel, every other number within 2e-5
 * of itself. A stroke another device moved by a pixel (about 1e-3 of the page) differs.
 */
/**
 * Saving rounds the page to whole pixels, so a position can come back up to half a pixel from where the board has it (measured
 * after the board's own save: up to about a tenth of a pixel). More than that is a change by the other device.
 */
const POSITION_TOLERANCE_PX = 0.5
/** A file keeps a position as one of so many steps of the page: on a tall page one step is some pixels. */
const FILE_STEPS = 65535
const VALUE_TOLERANCE = 2e-5
const closeValue = (a: number, b: number) => (a !== a && b !== b) || Math.abs(a - b) <= VALUE_TOLERANCE * Math.max(Math.abs(a), Math.abs(b)) + 1e-12
const closeJson = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return closeValue(a, b)
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => closeJson(item, b[index]))
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a as object)
    return keys.length === Object.keys(b as object).length && keys.every((key) => key in (b as object) && closeJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  }
  return a === b
}
/** How far a position may move in saving, as a part of the page per axis (half a pixel, see POSITION_TOLERANCE_PX). */
type SaveScale = { limitX: number; limitY: number }
const closeStrokes = (old: RawStroke, now: RawStroke, oldColumns: RawColumns, nowColumns: RawColumns, scale: SaveScale) => {
  const left = samplesOf(old, oldColumns)
  const right = samplesOf(now, nowColumns)
  if (!left || !right || left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const field = index % STRIDE
    const a = left[index]
    const b = right[index]
    if (field <= 1) {
      if (!(Math.abs(a - b) <= (field === 0 ? scale.limitX : scale.limitY))) return false
    } else if (!closeValue(a, b)) return false
  }
  const rest = (stroke: RawStroke) => { const copy: Record<string, unknown> = {}; for (const key of Object.keys(stroke)) if (key !== 'points' && key !== 'famdOpen' && key !== 'famdPts') copy[key] = stroke[key]; return copy }
  return closeJson(rest(old), rest(now))
}
const BOX_FIELDS = new Set(['sourceWidth', 'sourceHeight'])
/**
 * The page box of a saved page against the one the board measured: whole pixels, so at most half a pixel apart. Returns how
 * far a position may move in saving, per axis.
 */
const saveScaleOf = (previous: Record<string, unknown>, next: Record<string, unknown>): SaveScale | null => {
  const pw = previous.sourceWidth
  const nw = next.sourceWidth
  const ph = previous.sourceHeight
  const nh = next.sourceHeight
  if (typeof pw !== 'number' || typeof nw !== 'number' || typeof ph !== 'number' || typeof nh !== 'number' || !(pw > 0) || !(nw > 0) || !(ph > 0) || !(nh > 0)) return null
  if (Math.abs(pw - nw) > 0.5 + 1e-6 || Math.abs(ph - nh) > 0.5 + 1e-6) return null
  return { limitX: POSITION_TOLERANCE_PX / Math.min(pw, nw) + 1 / FILE_STEPS, limitY: POSITION_TOLERANCE_PX / Math.min(ph, nh) + 1 / FILE_STEPS }
}

/**
 * `previous` is the page the board holds (what it loaded, took or saved last), `next` the one
 * that arrived. Strokes have no ids in a note drawn here, so they are told apart by their place: append only, every earlier
 * stroke is in the new page unchanged and in the same order, the rest follow at the end.
 */
export const planExternalInk = (
  previous: { page: Record<string, unknown>; columns?: RawColumns },
  next: { page: Record<string, unknown>; columns?: RawColumns },
  maxAddedPoints = 30_000,
  /** `previous` is what this board saved (the file keeps it with a whole-pixel page box): compare with rounding, not exactly. */
  tolerant = false,
): ExternalInkPlan => {
  const before = previous.page.strokes
  const after = next.page.strokes
  if (!Array.isArray(before) || !Array.isArray(after)) return { kind: 'replace', reason: 'no strokes' }
  let scale: SaveScale = { limitX: 0, limitY: 0 }
  if (tolerant) {
    const box = saveScaleOf(previous.page, next.page)
    if (!box) return { kind: 'replace', reason: 'page box' }
    scale = box
    if (pageFieldsOf(previous.page, true) !== pageFieldsOf(next.page, true)) return { kind: 'replace', reason: 'page fields' }
  } else if (pageFieldsOf(previous.page) !== pageFieldsOf(next.page)) {
    return { kind: 'replace', reason: 'page fields' }
  }
  if (after.length < before.length) return { kind: 'replace', reason: 'fewer strokes' }
  for (let index = 0; index < before.length; index += 1) {
    const old = before[index] as RawStroke
    const now = after[index] as RawStroke
    if (!old || !now || typeof old !== 'object' || typeof now !== 'object') return { kind: 'replace', reason: 'unreadable stroke' }
    if (tolerant) {
      if (!closeStrokes(old, now, previous.columns, next.columns, scale)) return { kind: 'replace', reason: `a stroke changed (${index} of ${before.length})` }
      continue
    }
    const was = strokeFingerprint(old, previous.columns)
    if (was === null || was !== strokeFingerprint(now, next.columns)) return { kind: 'replace', reason: `a stroke changed (${index} of ${before.length})` }
  }
  const add: number[] = []
  let points = 0
  const seen = new Set<string>()
  for (const stroke of after as RawStroke[]) if (typeof stroke?.id === 'string') { if (seen.has(stroke.id)) return { kind: 'replace', reason: 'a stroke id twice' }; seen.add(stroke.id) }
  for (let index = before.length; index < after.length; index += 1) {
    const stroke = after[index] as RawStroke
    if (!stroke || typeof stroke !== 'object') return { kind: 'replace', reason: 'unreadable stroke' }
    add.push(index)
    points += pointCount(stroke)
  }
  if (points > maxAddedPoints) return { kind: 'replace', reason: 'too many new points' }
  return add.length ? { kind: 'append', add, points } : { kind: 'same' }
}

/**
 * Where the model's positions went since the board loaded its page, per axis as `new = old * x + bx`: the scalings of the
 * normalized space (the sheet measured, a resize) and the remaps of a page that grew or got a pad. A running composition.
 */
export type ModelMap = { x: number; y: number; bx: number; by: number }

/** The map that takes strokes from the frame of the page they came in (the model was `base` then) to the model now (`current`). */
export const arrivedStrokeScale = (current: ModelMap, base: ModelMap): ModelMap => ({
  x: current.x / base.x,
  y: current.y / base.y,
  bx: current.bx - current.x * base.bx / base.x,
  by: current.by - current.y * base.by / base.y,
})

type PageBox = { w: number; h: number; ox: number; oy: number }
type PlacedStroke = { points?: ReadonlyArray<{ x?: number; y?: number; t?: number }> }
/** Beside what a file rounds (`FILE_STEPS`): px of the paper, and thousandths of the page. */
const ON_PAPER_PX = 1
const ON_PAGE = 0.01

/**
 * The strokes of `added` that are not on the board yet. A page that was measured differently, or grew since, has other
 * fractions for the same strokes: they are compared on the paper, and as fractions of either page.
 */
export const strokesNotOnBoard = <T extends PlacedStroke>(added: readonly T[], from: PageBox, board: readonly PlacedStroke[], here: PageBox): T[] => {
  const lookup = (own: PageBox, other: PageBox, tolerance: number) => {
    const reach = { x: tolerance + (own.w + other.w) / FILE_STEPS, y: tolerance + (own.h + other.h) / FILE_STEPS }
    const place = (stroke: PlacedStroke, box: PageBox, k: number) => [(Number(stroke.points?.[k]?.x) || 0) * box.w - box.ox, (Number(stroke.points?.[k]?.y) || 0) * box.h - box.oy]
    const cells = new Map<string, PlacedStroke[]>()
    const cell = (count: number, x: number, y: number) => `${count}|${Math.floor(x / reach.x)}|${Math.floor(y / reach.y)}`
    for (const stroke of board) {
      const [x, y] = place(stroke, own, 0)
      const key = cell(stroke.points?.length ?? 0, x, y)
      const list = cells.get(key)
      if (list) list.push(stroke)
      else cells.set(key, [stroke])
    }
    return (stroke: PlacedStroke) => {
      const count = stroke.points?.length ?? 0
      const [x, y] = place(stroke, other, 0)
      for (let near = 0; near < 9; near += 1) {
        const there = cells.get(cell(count, x + ((near % 3) - 1) * reach.x, y + (Math.floor(near / 3) - 1) * reach.y))
        if (there?.some((twin) => {
          if (drawnApart({ points: stroke.points ?? [] }, { points: twin.points ?? [] })) return false
          for (let k = 0; k < count; k += 1) {
            const [a, b] = [place(stroke, other, k), place(twin, own, k)]
            if (Math.abs(a[0] - b[0]) > reach.x || Math.abs(a[1] - b[1]) > reach.y) return false
          }
          return true
        })) return true
      }
      return false
    }
  }
  const unit = { w: 1000, h: 1000, ox: 0, oy: 0 }
  const onPaper = lookup(here, from, ON_PAPER_PX)
  const onPage = lookup(unit, unit, ON_PAGE)
  return added.filter((stroke) => !onPaper(stroke) && !onPage(stroke))
}

/** How long a page that arrived waits before it is looked at again: it never gives up, it only slows down (about five minutes at 250 ms and 1 s, then every 5 s). */
export const externalInkRetryDelay = (attempt: number) => (attempt < 40 ? 250 : attempt < 330 ? 1000 : 5000)

/** True when the board's strokes are not the ones it had (drawn, erased, undone, replaced), whatever their number. */
export const boardEditedSince = (snapshot: ReadonlyArray<unknown>, current: ReadonlyArray<unknown>) => (
  current.length !== snapshot.length || current.some((stroke, index) => stroke !== snapshot[index])
)
