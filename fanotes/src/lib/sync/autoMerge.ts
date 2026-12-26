// Automatic merges for sync conflicts that are provably lossless. Everything here either returns a
// result that keeps every edit of both sides, or null, and null means "keep both files" (the
// conflict copy, as before). Nothing in this module is allowed to guess.
//
// Text (Markdown, the prose part of a .famd): a three-way line merge against the version both
// devices last had in common. Each side's changes are hunks of base lines replaced by new lines.
// The merge is accepted only when no hunk of one side overlaps or touches a hunk of the other side
// (at least one unchanged base line between them); identical hunks on both sides count once. The
// result is then checked by projection: taking the merge and putting the base lines back where the
// remote side changed them must give exactly the local text, and the same the other way round. So
// every line either side has is in the result, in its place, and nothing else changed.
//
// Text, same place: lines both sides added at the very same place (the end of a list) replace no line
// of the other side, so both blocks are kept, this device's first (lines both blocks start or end
// with count once). Only their order is a choice. A last line without a line break is merged as if it
// had one, and whether the result ends with a line break is settled three-way on its own.
//
// Ink (.famd): strokes carry no id in the file, so a stroke's identity is its full content (the
// exact JSON). Both sides' changes are "strokes added" and "strokes removed" against the base. The
// result is the local list minus what the remote side erased, plus what the remote side added, in
// order. Any other part of the payload must be changed on one side only (or identically on both).
// Duplicate strokes in one list, an unparseable side, or anything both sides changed differently
// means null. The first ink of a note, drawn on both devices, is put on one page before that (firstInk.ts).
//
// An ink page also carries data that is no drawing (INK_DERIVED): the invisible search transcript
// and its time, which the editor rewrites in a second save a few seconds after every ink edit, each
// device's recognition setting, the overlay quality stamp. They never decide whether the drawing can
// be merged; each is settled on its own and no transcript line of either side is dropped.
import type { MergeWhy } from './conflictInfo'
import { linkFirstInk, shareFirstInkPage } from './firstInk'
import { pagesDiffer, shareGrownPage } from './grownPage'
import { managedKindOf, mergeManagedText } from './managedMerge'
import { strokeForm } from './strokeForm'
import { renumberCallouts } from '../../../electron/noteAnnotation.mjs'
import { mergeNoteTextFieldParts } from '../../../electron/noteTextFieldMerge.mjs'
import { famdEncodingForSave, parseFamd, serializeFamd, stripFamdPayload, type FamdPayload } from '../famd'

const MAX_MERGE_CHARS = 8 * 1024 * 1024
/** Lines of the changed middle part (after common prefix and suffix) per side, and the size of the LCS table. */
const MAX_MIDDLE_LINES = 20_000
const MAX_TABLE_CELLS = 6_000_000

const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()

/** Lines with their terminators, so joining them gives back the exact text (CR, missing final newline and all). */
export const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/gu) ?? []

type Hunk = { start: number; end: number; lines: string[] }

/** Hunks that turn `base` into `edit`: base lines [start, end) are replaced by `lines`. Null when the texts are too large to compare. */
const hunksOf = (base: string[], edit: string[]): Hunk[] | null => {
  let prefix = 0
  while (prefix < base.length && prefix < edit.length && base[prefix] === edit[prefix]) prefix += 1
  let suffix = 0
  while (suffix < base.length - prefix && suffix < edit.length - prefix && base[base.length - 1 - suffix] === edit[edit.length - 1 - suffix]) suffix += 1
  const left = base.slice(prefix, base.length - suffix)
  const right = edit.slice(prefix, edit.length - suffix)
  if (!left.length && !right.length) return []
  if (left.length > MAX_MIDDLE_LINES || right.length > MAX_MIDDLE_LINES || (left.length + 1) * (right.length + 1) > MAX_TABLE_CELLS) return null
  // Longest common subsequence of the middle parts; every row fits Uint16 because both sides stay below 65535 lines.
  const columns = right.length + 1
  const table = new Uint16Array((left.length + 1) * columns)
  for (let row = left.length - 1; row >= 0; row -= 1) {
    for (let column = right.length - 1; column >= 0; column -= 1) {
      table[row * columns + column] = left[row] === right[column]
        ? table[(row + 1) * columns + column + 1] + 1
        : Math.max(table[(row + 1) * columns + column], table[row * columns + column + 1])
    }
  }
  const hunks: Hunk[] = []
  let row = 0
  let column = 0
  let open: Hunk | null = null
  const close = () => { if (open) { hunks.push(open); open = null } }
  while (row < left.length || column < right.length) {
    if (row < left.length && column < right.length && left[row] === right[column]) {
      close()
      row += 1
      column += 1
    } else if (column < right.length && (row >= left.length || table[row * columns + column + 1] >= table[(row + 1) * columns + column])) {
      open ??= { start: prefix + row, end: prefix + row, lines: [] }
      open.lines.push(right[column])
      column += 1
    } else {
      open ??= { start: prefix + row, end: prefix + row, lines: [] }
      row += 1
      open.end = prefix + row
    }
  }
  close()
  return hunks
}

const sameHunk = (left: Hunk, right: Hunk) => left.start === right.start && left.end === right.end && left.lines.length === right.lines.length && left.lines.every((line, index) => line === right.lines[index])
/** Closed intervals: hunks that overlap, or touch without an unchanged base line between them, are one edit region. */
const touches = (left: Hunk, right: Hunk) => left.start <= right.end && right.start <= left.end

type Segment = { from: 'base' | 'local' | 'remote' | 'both'; base: string[]; lines: string[] }

/**
 * Three-way line merge. Returns the merged text, or null when the two sides changed the same region
 * (or the text is too large to compare). `local === remote` and one-sided changes merge trivially.
 */
export const mergeTextStrict = (base: string, local: string, remote: string): string | null => {
  if (local === remote) return local
  if (local === base) return remote
  if (remote === base) return local
  // A side that only rewrote the line endings or the byte-order mark (a Windows editor) made no edit of its own:
  // the other side's text, as it is.
  if (sameTextIgnoringLineEndings(local, base)) return remote
  if (sameTextIgnoringLineEndings(remote, base)) return local
  if (base.length > MAX_MERGE_CHARS || local.length > MAX_MERGE_CHARS || remote.length > MAX_MERGE_CHARS) return null
  // Most notes end without a line break, and a line added after such a last line would count as an edit of that
  // line (it gains its terminator). So the lines are merged with every last line terminated, and whether the result
  // ends with a line break is settled on its own, three-way: a side that changed it decides, else it stays.
  const terminator = (base || local).includes('\r\n') ? '\r\n' : '\n'
  const open = (text: string) => text !== '' && !text.endsWith('\n')
  const closed = (text: string) => (open(text) ? text + terminator : text)
  const merged = mergeLinesStrict(closed(base), closed(local), closed(remote))
  if (merged === null) return null
  const endsOpen = open(local) === open(remote) || open(remote) === open(base) ? open(local) : open(remote)
  if (!endsOpen || !merged.endsWith('\n')) return merged
  return merged.slice(0, merged.endsWith(terminator) ? -terminator.length : -1)
}

const textReason = (...texts: string[]) => (texts.some((text) => text.length > MAX_MERGE_CHARS) ? 'text-too-large' : 'text-same-place')

/** `mergeTextStrict` for three texts whose last lines are all terminated (or empty). */
const mergeLinesStrict = (base: string, local: string, remote: string): string | null => {
  if (local === remote) return local
  if (local === base) return remote
  if (remote === base) return local
  const baseLines = splitLines(base)
  const localHunks = hunksOf(baseLines, splitLines(local))
  const remoteHunks = hunksOf(baseLines, splitLines(remote))
  if (!localHunks || !remoteHunks) return null
  const events = [
    ...localHunks.map((hunk) => ({ hunk, side: 'local' as const })),
    ...remoteHunks.map((hunk) => ({ hunk, side: 'remote' as const })),
  ].sort((a, b) => a.hunk.start - b.hunk.start || a.hunk.end - b.hunk.end || (a.side === 'local' ? -1 : 1))
  const segments: Segment[] = []
  let cursor = 0
  for (let index = 0; index < events.length; index += 1) {
    const { hunk, side } = events[index]
    const next = events[index + 1]
    let from: Segment['from'] = side
    if (next && touches(hunk, next.hunk)) {
      // Both sides edited this region. Only the very same edit on both sides is safe to take once.
      if (next.side === side) return null
      const after = events[index + 2]
      if (after && touches(hunk, after.hunk)) return null
      if (!sameHunk(hunk, next.hunk)) {
        // Lines added by both sides at the very same place, replacing nothing (two devices that each add to the end
        // of a list): no line of either side is touched by the other, so both blocks stay, this device's first.
        // Anything that replaces or removes a base line here is an edit of the same region and is refused.
        const sameGap = hunk.start === hunk.end && next.hunk.start === next.hunk.end && hunk.start === next.hunk.start
        if (!sameGap || side !== 'local') return null
        if (hunk.start < cursor) return null
        if (hunk.start > cursor) segments.push({ from: 'base', base: baseLines.slice(cursor, hunk.start), lines: baseLines.slice(cursor, hunk.start) })
        // Lines both blocks start or end with (one device went on from what the other already had) count once.
        const mine = hunk.lines
        const theirs = next.hunk.lines
        let head = 0
        while (head < mine.length && head < theirs.length && mine[head] === theirs[head]) head += 1
        let tail = 0
        while (tail < mine.length - head && tail < theirs.length - head && mine[mine.length - 1 - tail] === theirs[theirs.length - 1 - tail]) tail += 1
        segments.push(
          { from: 'both', base: [], lines: mine.slice(0, head) },
          { from: 'local', base: [], lines: mine.slice(head, mine.length - tail) },
          { from: 'remote', base: [], lines: theirs.slice(head, theirs.length - tail) },
          { from: 'both', base: [], lines: mine.slice(mine.length - tail) },
        )
        cursor = hunk.end
        index += 1
        continue
      }
      from = 'both'
      index += 1
    }
    if (hunk.start < cursor) return null
    if (hunk.start > cursor) segments.push({ from: 'base', base: baseLines.slice(cursor, hunk.start), lines: baseLines.slice(cursor, hunk.start) })
    segments.push({ from, base: baseLines.slice(hunk.start, hunk.end), lines: hunk.lines })
    cursor = hunk.end
  }
  if (cursor < baseLines.length) segments.push({ from: 'base', base: baseLines.slice(cursor), lines: baseLines.slice(cursor) })
  const merged = segments.map((segment) => segment.lines.join('')).join('')
  // Projection proof: undoing the other side's edits must give back each side exactly.
  const asLocal = segments.map((segment) => (segment.from === 'remote' ? segment.base : segment.lines).join('')).join('')
  const asRemote = segments.map((segment) => (segment.from === 'local' ? segment.base : segment.lines).join('')).join('')
  if (asLocal !== local || asRemote !== remote) return null
  return merged
}

/** Same text apart from line endings or a byte-order mark: the same note on a Windows and a Linux device. */
export const sameTextIgnoringLineEndings = (left: string, right: string) => {
  if (left === right) return true
  const plain = (text: string) => text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  return plain(left) === plain(right)
}

/** JSON with sorted object keys, so two equal values always compare equal. */
const stable = (value: unknown): string => {
  if (value === undefined) return 'undefined'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`
}

/**
 * The same note written by another writer: the same prose (line endings and a byte-order mark aside) and the same
 * payload whatever the order of its keys (the desktop and Android do not write them in one order). Page statistics
 * and the save times are no content, as for the identity hash. Two notes that are equal here hold the same strokes,
 * text boxes and annotations, value for value; anything else (another encoding, unreadable bytes) is not "the same".
 */
export const sameNoteContent = (left: Uint8Array, right: Uint8Array): boolean => {
  try {
    const [l, r] = [decoder.decode(left), decoder.decode(right)]
    if (l === r) return true
    const [pl, pr] = [parseFamd(l), parseFamd(r)]
    if (!pl.payload && !pr.payload) return !l.includes('fanotes-famd:') && !r.includes('fanotes-famd:') && sameTextIgnoringLineEndings(l, r)
    if (!pl.payload || !pr.payload || famdEncodingForSave(l) !== famdEncodingForSave(r)) return false
    if (!sameTextIgnoringLineEndings(pl.markdown, pr.markdown)) return false
    const content = (payload: FamdPayload) => {
      const { pageStats: _pageStats, updatedAt: _updatedAt, ink, ...rest } = payload as FamdPayload & Record<string, unknown>
      const page = ink && typeof ink === 'object' && !Array.isArray(ink) ? { ...(ink as Record<string, unknown>), updatedAt: undefined } : ink
      return stable({ ...rest, ink: page })
    }
    return content(pl.payload) === content(pr.payload)
  } catch {
    return false
  }
}

const NO_MERGE = Symbol('no-merge')
type Merged = unknown | typeof NO_MERGE

/** One value that only one side changed (or both the same way). */
const mergeValue = (base: unknown, local: unknown, remote: unknown): Merged => {
  const [b, l, r] = [stable(base), stable(local), stable(remote)]
  if (l === r) return local
  if (l === b) return remote
  if (r === b) return local
  return NO_MERGE
}

const laterStamp = (local: unknown, remote: unknown) => {
  const l = typeof local === 'string' ? local : ''
  const r = typeof remote === 'string' ? remote : ''
  return (Date.parse(r) || 0) > (Date.parse(l) || 0) ? remote : local
}

/** A stroke's text for comparing it (strokeForm.ts), worked out once per stroke. */
const strokeForms = new WeakMap<object, string>()
const strokeKey = (stroke: unknown): string => {
  if (typeof stroke !== 'object' || stroke === null) return stable(stroke)
  const known = strokeForms.get(stroke) ?? strokeForm(stroke, stable)
  strokeForms.set(stroke, known)
  return known
}

/** Strokes by content. Null when a list holds the same stroke twice (then identity by content is ambiguous). */
const strokeKeys = (list: unknown[], keyOf: (value: unknown) => string): string[] | null => {
  const keys = list.map(keyOf)
  return new Set(keys).size === keys.length ? keys : null
}

/** `keyOf`: what makes two entries the same. A stroke both sides have is written as the remote side has it. */
export const mergeStrokesStrict = (base: unknown, local: unknown, remote: unknown, keyOf: (value: unknown) => string = strokeKey): unknown[] | null => {
  const asList = (value: unknown) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : null)
  const [b, l, r] = [asList(base), asList(local), asList(remote)]
  if (!b || !l || !r) return null
  const [bk, lk, rk] = [strokeKeys(b, keyOf), strokeKeys(l, keyOf), strokeKeys(r, keyOf)]
  if (!bk || !lk || !rk) return null
  const baseSet = new Set(bk)
  const localSet = new Set(lk)
  const remoteSet = new Set(rk)
  const theirs = new Map(rk.map((key, index) => [key, r[index]]))
  const removedRemote = new Set(bk.filter((key) => !remoteSet.has(key)))
  const result: unknown[] = []
  const resultKeys = new Set<string>()
  l.forEach((stroke, index) => {
    if (removedRemote.has(lk[index])) return
    result.push(theirs.get(lk[index]) ?? stroke)
    resultKeys.add(lk[index])
  })
  r.forEach((stroke, index) => {
    if (baseSet.has(rk[index]) || resultKeys.has(rk[index])) return
    result.push(stroke)
    resultKeys.add(rk[index])
  })
  // Every stroke either side added is there, and only strokes one side erased are gone.
  for (const key of [...lk, ...rk]) if (!baseSet.has(key) && !resultKeys.has(key)) return null
  for (const key of bk) if (!resultKeys.has(key) && localSet.has(key) && remoteSet.has(key)) return null
  return result
}

/**
 * Parts of an ink page that are no drawing: derived from the strokes (the invisible search transcript and its time,
 * the detected mode, the solver's results) or this device's settings (the recognition preference, the overlay
 * quality stamp). The editor rewrites the transcript in a save of its own a few seconds after every ink edit, so
 * these can differ between two devices although nobody changed the drawing. They never decide whether strokes can be united.
 */
const INK_DERIVED = new Set([
  'searchTranscript',
  'transcriptUpdatedAt',
  'transcriptMode',
  'recognitionPreference',
  'detectedRecognitionMode',
  'mathSolverEnabled',
  'mathSolverHistory',
  'overlayQuality',
  'overlayQualityZoom',
])

/**
 * Two search transcripts both sides changed: this device's lines, then every line the other side has that neither
 * the base nor this device holds. No recognized (or hand-corrected) line of either side is dropped; a line the other
 * side removed can stay, which only means the search still finds it until the page is read again.
 */
const uniteTranscripts = (base: string, local: string, remote: string) => {
  const lines = (text: string) => text.split('\n')
  const known = new Set([...lines(base), ...lines(local)])
  const added: string[] = []
  for (const line of lines(remote)) {
    if (!line.replace(/[ \t\r]/gu, '') || known.has(line)) continue
    known.add(line)
    added.push(line)
  }
  return added.length ? [...(local ? [local] : []), ...added].join('\n') : local
}

const mergeDerivedInk = (key: string, base: unknown, local: unknown, remote: unknown): Merged => {
  const simple = mergeValue(base, local, remote)
  if (simple !== NO_MERGE) return simple
  if (key === 'transcriptUpdatedAt') return laterStamp(local, remote)
  if (key === 'searchTranscript') return typeof local === 'string' && typeof remote === 'string' ? uniteTranscripts(typeof base === 'string' ? base : '', local, remote) : NO_MERGE
  // Results the solver gave on each device: every entry of both, none twice.
  if (key === 'mathSolverHistory') return mergeStrokesStrict(base, local, remote, stable) ?? NO_MERGE
  // A setting both devices changed differently: this device's stays.
  return local
}

/** An origin of 0 and an empty list are written by one app and left out by the other. */
const pagePart = (key: string, value: unknown) => (
  value === null || (Array.isArray(value) && !value.length) || (value === 0 && (key === 'sourceOriginX' || key === 'sourceOriginY')) ? undefined : value
)

const sameStrokes = (left: unknown, right: unknown) => {
  const [l, r] = [left ?? [], right ?? []]
  return l === r || (Array.isArray(l) && Array.isArray(r) ? l.length === r.length && l.every((stroke, index) => strokeKey(stroke) === strokeKey(r[index])) : stable(l) === stable(r))
}

/** Whether two drawings are the same, but for what one app leaves out and for what is no drawing. */
const sameDrawing = (left: Record<string, unknown>, right: Record<string, unknown>, strokes = true) => (
  [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((key) => !INK_DERIVED.has(key) && key !== 'updatedAt' && key !== 'inkHistory').every((key) => (
    key === 'strokes' ? !strokes || sameStrokes(left[key], right[key]) : stable(pagePart(key, left[key])) === stable(pagePart(key, right[key]))
  ))
)

const mergeInk = (base: unknown, local: unknown, remote: unknown): Merged => {
  const simple = mergeValue(base, local, remote)
  if (simple !== NO_MERGE) return simple
  const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  if (!isRecord(local) || !isRecord(remote) || (base !== null && base !== undefined && !isRecord(base))) return NO_MERGE
  const b = (base ?? {}) as Record<string, unknown>
  const keys = new Set([...Object.keys(b), ...Object.keys(local), ...Object.keys(remote)])
  // The drawing: the strokes and everything they are stored against. Stroke points are fractions of the drawing's
  // frame (source size and origin, which grow while one draws), so the drawing of one side is only ever taken whole,
  // or its strokes are united with the other side's when everything else about the drawing is the same on both
  // sides: a stroke from a smaller frame would land in the wrong place.
  // One side left the drawing as it was (it only rewrote the transcript, say): the other side's drawing, as it is.
  const whole = sameDrawing(local, remote, true) || sameDrawing(remote, b, true) ? local : sameDrawing(local, b, true) ? remote : null
  if (!whole && !sameDrawing(local, remote, false)) return NO_MERGE
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    let value: Merged
    if (key === 'updatedAt') value = laterStamp(local[key], remote[key])
    else if (key === 'inkHistory') continue
    else if (INK_DERIVED.has(key)) value = mergeDerivedInk(key, b[key], local[key], remote[key])
    else if (whole) value = whole[key]
    else if (key === 'strokes') value = mergeStrokesStrict(b[key], local[key], remote[key]) ?? NO_MERGE
    // The same on both sides, but for what one app leaves out.
    else value = remote[key] ?? local[key]
    if (value === NO_MERGE) return NO_MERGE
    if (value !== undefined) out[key] = value
  }
  // The undo history names strokes by their place in the list. It is kept only when the merged list is exactly
  // the list that history belongs to; otherwise the merge starts without undo steps (the key is optional).
  const merged = stable(out.strokes ?? [])
  if (local.inkHistory !== undefined && merged === stable(local.strokes ?? [])) out.inkHistory = local.inkHistory
  else if (remote.inkHistory !== undefined && merged === stable(remote.strokes ?? [])) out.inkHistory = remote.inkHistory
  return out
}

/**
 * Boxes and annotations are lists of items with an id. Both sides can add, edit or delete different items: every
 * item is decided on its own against the base. An item only one side touched takes that side (an add, an edit or a
 * delete); the same result on both sides counts once. The same item changed differently on both sides, or deleted on
 * one side and edited on the other, is refused (the whole note is kept twice, as before). Nothing is guessed.
 * `ignore` names keys that are not content (the edit time of a text box).
 */
const mergeItemsById = (base: unknown, local: unknown, remote: unknown, ignore: readonly string[] = [], both?: (base: Record<string, unknown>, local: Record<string, unknown>, remote: Record<string, unknown>) => Record<string, unknown> | null): unknown[] | typeof NO_MERGE => {
  const asList = (value: unknown) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : null)
  const [b, l, r] = [asList(base), asList(local), asList(remote)]
  if (!b || !l || !r) return NO_MERGE
  const index = (list: unknown[]) => {
    const map = new Map<string, Record<string, unknown>>()
    for (const item of list) {
      const id = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>).id : undefined
      if (typeof id !== 'string' || map.has(id)) return null
      map.set(id, item as Record<string, unknown>)
    }
    return map
  }
  const [bm, lm, rm] = [index(b), index(l), index(r)]
  if (!bm || !lm || !rm) return NO_MERGE
  const content = (item: Record<string, unknown> | undefined) => {
    if (!item) return 'missing'
    const copy = { ...item }
    for (const key of ignore) delete copy[key]
    return stable(copy)
  }
  const stampOf = (item: Record<string, unknown> | undefined) => (item && typeof item.updatedAt === 'number' ? item.updatedAt : 0)
  const out: unknown[] = []
  for (const id of new Set([...lm.keys(), ...rm.keys()])) {
    const [bi, li, ri] = [bm.get(id), lm.get(id), rm.get(id)]
    const [bc, lc, rc] = [content(bi), content(li), content(ri)]
    let item: Record<string, unknown> | undefined
    if (lc === rc) item = stampOf(ri) > stampOf(li) ? ri : li
    else if (lc === bc) item = ri
    else if (rc === bc) item = li
    else if (both && bi && li && ri) {
      // Both sides changed an item that is on all three sides: the caller may keep both edits part by part.
      const combined = both(bi, li, ri)
      if (!combined) return NO_MERGE
      item = combined
    } else return NO_MERGE
    if (item) out.push(item)
  }
  return out
}

const mergeTombstones = (local: unknown, remote: unknown): unknown[] | typeof NO_MERGE => {
  const latest = new Map<string, number>()
  for (const list of [local, remote]) {
    if (list === undefined || list === null) continue
    if (!Array.isArray(list)) return NO_MERGE
    for (const entry of list) {
      const record = entry as Record<string, unknown> | null
      if (!record || typeof record.id !== 'string' || typeof record.deletedAt !== 'number') return NO_MERGE
      latest.set(record.id, Math.max(latest.get(record.id) ?? 0, record.deletedAt))
    }
  }
  return [...latest].sort((a, b) => b[1] - a[1]).map(([id, deletedAt]) => ({ id, deletedAt }))
}

const mergeAnnotations = (base: unknown, local: unknown, remote: unknown): Merged => {
  const merged = mergeItemsById(base, local, remote)
  if (merged === NO_MERGE) return NO_MERGE
  // Two devices that each added "label 3" would show the number twice: the numbers are derived, so they are redone.
  const numbers = (merged as Array<Record<string, unknown>>).filter((item) => item.kind === 'callout' && item.num).map((item) => item.num)
  return new Set(numbers).size === numbers.length ? merged : renumberCallouts(merged as never)
}

/** Which part of the ink stopped the merge: another drawing frame on each side, the strokes, or something else. */
const inkReason = (local: unknown, remote: unknown) => {
  const left = (local && typeof local === 'object' ? local : {}) as Record<string, unknown>
  const right = (remote && typeof remote === 'object' ? remote : {}) as Record<string, unknown>
  const frame = [...new Set([...Object.keys(left), ...Object.keys(right)])].some((key) => !INK_DERIVED.has(key) && key !== 'updatedAt' && key !== 'inkHistory' && key !== 'strokes' && stable(left[key]) !== stable(right[key]))
  return frame ? 'ink-frame' : stable(left.strokes) !== stable(right.strokes) ? 'ink-strokes' : 'ink-other'
}

const PAYLOAD_LOCAL_ONLY = new Set(['pageStats'])

const mergePayload = (base: FamdPayload, local: FamdPayload, remote: FamdPayload, why: MergeWhy): FamdPayload | null => {
  const b = base as unknown as Record<string, unknown>
  const l = local as unknown as Record<string, unknown>
  const r = remote as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) {
    if (PAYLOAD_LOCAL_ONLY.has(key)) continue
    let value: Merged
    if (key === 'updatedAt') value = laterStamp(l[key], r[key])
    else if (key === 'ink') value = mergeInk(b[key], l[key], r[key])
    else value = mergeValue(b[key], l[key], r[key])
    // Boxes and annotations that both sides changed differently may still be different items.
    if (value === NO_MERGE && key === 'textFields') value = mergeItemsById(b[key], l[key], r[key], ['updatedAt'], (bi, li, ri) => mergeNoteTextFieldParts(bi as never, li as never, ri as never) as Record<string, unknown> | null)
    else if (value === NO_MERGE && key === 'textFieldTombstones') value = mergeTombstones(l[key], r[key])
    else if (value === NO_MERGE && key === 'annotations') value = mergeAnnotations(b[key], l[key], r[key])
    if (value === NO_MERGE) {
      why.reason = key === 'ink' ? inkReason(l[key], r[key]) : key === 'textFields' ? 'textbox-same' : key === 'annotations' ? 'annotation-same' : 'payload-other'
      return null
    }
    if (value !== undefined) out[key] = value
  }
  if (!Array.isArray(out.worksheets)) out.worksheets = []
  return out as unknown as FamdPayload
}

const strokesOf = (payload: FamdPayload | null) => {
  const ink = payload?.ink as Record<string, unknown> | null | undefined
  return Array.isArray(ink?.strokes) ? (ink!.strokes as unknown[]).map(stable) : []
}

type Parsed = ReturnType<typeof parseFamd>

/**
 * The three versions of a note; one that got its first ink on both sides, with one ink link and one page (firstInk.ts).
 * Null: such a note, and it is not certain.
 */
const withOneFirstInk = (sides: Parsed[]): Parsed[] | null => {
  const [base, local, remote] = sides
  const [b, l, r] = [base.payload!, local.payload!, remote.payload!]
  if (b.ink || !l.ink || !r.ink || stable(l.ink) === stable(r.ink)) return sides
  const linked = linkFirstInk(base.markdown, local.markdown, remote.markdown)
  if (!linked) return sides
  const inks = shareFirstInkPage(l, r, (key) => INK_DERIVED.has(key), (left, right) => stable(left) === stable(right), strokeKey)
  if (!inks) return null
  return [
    // Another paper on each side: this device's, as for the one in the ink.
    { markdown: linked.base, payload: { ...b, ...(l.paperStyle && r.paperStyle ? { paperStyle: r.paperStyle } : {}), ink: inks.base } },
    { markdown: linked.local, payload: { ...l, ink: inks.local } },
    { markdown: remote.markdown, payload: { ...r, ink: inks.remote } },
  ]
}

/** The three versions of a note whose page grew while both sides drew on it, on one page (grownPage.ts). Null: not certain. */
const withOnePage = (sides: Parsed[]): Parsed[] | null => {
  const payloads = sides.map((side) => side.payload!) as [FamdPayload, FamdPayload, FamdPayload]
  if (!payloads.every((payload) => payload.ink) || !pagesDiffer(payloads)) return sides
  const [b, l, r] = payloads.map((payload) => payload.ink as Record<string, unknown>)
  // Only one side changed the drawing: it is taken as it is.
  if (sameDrawing(l, b) || sameDrawing(r, b) || sameDrawing(l, r)) return sides
  const inks = shareGrownPage(payloads, (key) => INK_DERIVED.has(key), stable)
  return inks && sides.map((side, index) => ({ markdown: side.markdown, payload: { ...payloads[index], ink: inks[index] } }))
}

/** The prose of a note: by lines, or entry by entry when it holds the task list or the calendar (JSON, never by lines). */
const mergeProse = (base: string | null, local: string, remote: string, why: MergeWhy): string | null => {
  const managed = managedKindOf(local, remote)
  why.reason = managed ? 'check-failed' : textReason(base ?? '', local, remote)
  if (managed) return mergeManagedText(managed, base, local, remote)
  return base === null ? null : mergeTextStrict(base, local, remote)
}

/** The task list or the calendar, entry by entry. `base` null: no common version is known. Null: another note, or not certain. */
export const mergeManagedNote = (base: Uint8Array | null, local: Uint8Array, remote: Uint8Array, why: MergeWhy = {}): Uint8Array | null => {
  why.reason = 'unparsable'
  try {
    const [localText, remoteText] = [decoder.decode(local), decoder.decode(remote)]
    if (`${localText}${remoteText}`.includes('fanotes-famd:') || !managedKindOf(localText, remoteText)) return null
    const merged = mergeProse(base && decoder.decode(base), localText, remoteText, why)
    return merged === null ? null : encoder.encode(merged)
  } catch {
    return null
  }
}

/**
 * Three-way merge of a .md/.markdown/.famd note. Inputs are the canonical sync bytes (page statistics removed).
 * Returns the merged bytes, or null when the merge is not provably lossless.
 */
export const mergeNoteStrict = (base: Uint8Array, local: Uint8Array, remote: Uint8Array, why: MergeWhy = {}): Uint8Array | null => {
  // Overwritten on the way; what stands there when the function gives up is the reason (for the diagnostics only).
  why.reason = 'unparsable'
  let baseText: string
  let localText: string
  let remoteText: string
  try {
    baseText = decoder.decode(base)
    localText = decoder.decode(local)
    remoteText = decoder.decode(remote)
  } catch {
    return null
  }
  const parsed = [baseText, localText, remoteText].map((text) => {
    try { return parseFamd(text) } catch { return null }
  })
  if (parsed.some((item) => item === null)) return null
  const withPayload = parsed.filter((item) => item!.payload).length
  why.reason = 'ink-frame'
  const linked = withPayload === 3 ? withOneFirstInk(parsed as Parsed[]) : parsed as Parsed[]
  const sides = linked && withPayload === 3 ? withOnePage(linked) : linked
  if (!sides) return null
  const [pb, pl, pr] = sides
  if (withPayload === 0) {
    // Plain Markdown on all three sides: merge the exact bytes.
    if ([baseText, localText, remoteText].some((text) => text.includes('fanotes-famd:'))) return null
    const merged = mergeProse(baseText, localText, remoteText, why)
    return merged === null ? null : encoder.encode(merged)
  }
  why.reason = 'payload-missing'
  if (withPayload !== 3) return null
  const markdown = mergeProse(pb.markdown, pl.markdown, pr.markdown, why)
  if (markdown === null) return null
  // v2 stores points packed (rounded); v1 keeps them as written. When the three copies are not stored the same way,
  // the same stroke would not compare equal, so all three are read as v2 stores them and the merge is saved as v2.
  const encodings = new Set([baseText, localText, remoteText].map((text) => famdEncodingForSave(text)))
  const encoding = encodings.size > 1 ? 'v2' : famdEncodingForSave(localText)
  let payloads: FamdPayload[]
  why.reason = 'unparsable'
  try {
    payloads = encodings.size > 1
      ? [pb, pl, pr].map((item) => parseFamd(serializeFamd(item.markdown, item.payload!, 'v2')).payload!)
      : [pb.payload!, pl.payload!, pr.payload!]
  } catch {
    return null
  }
  if (payloads.some((item) => !item)) return null
  const payload = mergePayload(payloads[0], payloads[1], payloads[2], why)
  if (!payload) return null
  why.reason = 'check-failed'
  let text: string
  try {
    text = serializeFamd(markdown, payload, encoding)
  } catch {
    return null
  }
  // The written file must read back as exactly this merge: same prose, every stroke either side added, none the other kept.
  let check: ReturnType<typeof parseFamd>
  try { check = parseFamd(text) } catch { return null }
  if (!check.payload || check.markdown !== stripFamdPayload(markdown)) return null
  // Saving may store points more compactly (v2 packs them); what counts is that the file holds exactly the merged
  // list as this encoding stores it: same strokes, same order, none dropped.
  const got = strokesOf(check.payload)
  let expected: string[]
  try {
    expected = strokesOf(parseFamd(serializeFamd('', { ...payload, textFields: undefined, annotations: undefined }, encoding)).payload)
  } catch {
    return null
  }
  const wanted = (payload.ink as Record<string, unknown> | null)?.strokes
  if (got.length !== (Array.isArray(wanted) ? wanted.length : 0)) return null
  if (got.length !== expected.length || got.some((key, index) => key !== expected[index])) return null
  return encoder.encode(text)
}
