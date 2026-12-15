// An open page whose file changed under it (the other device through the sync, another program): which strokes are new.
// The board then keeps its model and its picture and takes only the strokes that were added at the end, instead of
// dropping the board and painting the whole page again. Anything else (a stroke removed, moved, recoloured, a new page
// size, another layer or section) is `replace`, and the caller loads the page as it always did.
// Both sides are raw saved strokes (the parsed drawing JSON, a packed page has `famdOpen` entries and one column list), so
// nothing here builds a point object.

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

const pageFieldsOf = (page: Record<string, unknown>) => {
  const rest: Record<string, unknown> = {}
  for (const key of Object.keys(page)) if (!IGNORED_PAGE_FIELDS.has(key)) rest[key] = page[key]
  return JSON.stringify(rest)
}

/**
 * `previous` is the page the board holds (what it loaded or last saved), `next` the one that arrived; `present` are the
 * ids of the strokes the board shows now (it may have drawn more since, and saved). Append only: every earlier stroke
 * is in the new page unchanged and in the same order, the rest follow at the end and are not on the board yet.
 */
export const planExternalInk = (
  previous: { page: Record<string, unknown>; columns?: RawColumns },
  next: { page: Record<string, unknown>; columns?: RawColumns },
  present: ReadonlySet<string>,
  maxAddedPoints = 30_000,
): ExternalInkPlan => {
  const before = previous.page.strokes
  const after = next.page.strokes
  if (!Array.isArray(before) || !Array.isArray(after)) return { kind: 'replace', reason: 'no strokes' }
  if (pageFieldsOf(previous.page) !== pageFieldsOf(next.page)) return { kind: 'replace', reason: 'page fields' }
  if (after.length < before.length) return { kind: 'replace', reason: 'fewer strokes' }
  for (let index = 0; index < before.length; index += 1) {
    const old = before[index] as RawStroke
    const now = after[index] as RawStroke
    if (!old || !now || typeof old.id !== 'string' || old.id !== now.id) return { kind: 'replace', reason: 'order or ids' }
    const was = strokeFingerprint(old, previous.columns)
    if (was === null || was !== strokeFingerprint(now, next.columns)) return { kind: 'replace', reason: 'a stroke changed' }
  }
  const add: number[] = []
  let points = 0
  const seen = new Set<string>(before.map((stroke) => (stroke as RawStroke).id as string))
  for (let index = before.length; index < after.length; index += 1) {
    const stroke = after[index] as RawStroke
    if (!stroke || typeof stroke !== 'object' || typeof stroke.id !== 'string' || seen.has(stroke.id)) return { kind: 'replace', reason: 'new stroke without an id' }
    seen.add(stroke.id)
    // Already on the board (it was drawn here and saved, the other device has it too): nothing to add, and it must not appear twice.
    if (present.has(stroke.id)) continue
    add.push(index)
    points += pointCount(stroke)
  }
  if (points > maxAddedPoints) return { kind: 'replace', reason: 'too many new points' }
  return add.length ? { kind: 'append', add, points } : { kind: 'same' }
}
