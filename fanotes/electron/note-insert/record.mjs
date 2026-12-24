// The drawing record of a note (`.fanotes/assets/<id>.json`) beside an insertion. It is a copy of the note's ink page for
// other readers, but an old note can have its handwriting only there. So it is never written over with strokes missing.
import { strokeRhythm } from './core.mjs'

/** Every stroke of a page, those of folded sections as well. */
const allStrokes = (value, found = [], depth = 0) => {
  if (!value || typeof value !== 'object' || depth > 24) return found
  if (Array.isArray(value)) { for (const item of value) allStrokes(item, found, depth + 1); return found }
  for (const stroke of Array.isArray(value.strokes) ? value.strokes : []) if (stroke && typeof stroke === 'object') found.push(stroke)
  allStrokes(value.sections, found, depth + 1)
  return allStrokes(value.hidden, found, depth + 1)
}
/** A stroke whatever its place: an insertion may give the sheet another size. One in a form unknown here is only like itself. */
const nameOf = (stroke) => (Array.isArray(stroke.points) ? `${strokeRhythm(stroke)}:${stroke.color ?? ''}` : JSON.stringify(stroke))

const countOf = (strokes) => {
  const count = new Map()
  for (const stroke of strokes) count.set(nameOf(stroke), (count.get(nameOf(stroke)) ?? 0) + 1)
  return count
}
/** Takes one stroke of that name out of `count`; false when there is none. */
const take = (count, stroke) => {
  const left = count.get(nameOf(stroke)) ?? 0
  if (left) count.set(nameOf(stroke), left - 1)
  return left > 0
}

/** The record without the strokes an insertion brought. */
export const withoutPlacedStrokes = (record, placed) => {
  const own = countOf(placed.strokes ?? [])
  return { ...record, strokes: record.strokes.filter((stroke) => !take(own, stroke)) }
}

/**
 * Whether the record may be written over with `next`: 'write' when every stroke of it is there or came with the insertion.
 * A stroke is missing: 'keep' when the note's own file has a page (`hadPage`; the record is only behind, as after an edit
 * on a device that writes none), 'stop' when it may be the only place of that stroke.
 */
export const keepsRecord = ({ record, next, placed, hadPage }) => {
  const there = countOf(allStrokes(next))
  const brought = countOf(placed?.strokes ?? [])
  const missing = allStrokes(record).some((stroke) => !take(there, stroke) && !take(brought, stroke))
  return !missing ? 'write' : hadPage ? 'keep' : 'stop'
}
