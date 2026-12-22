/**
 * How the invisible handwriting transcript follows the ink.
 *
 * Transcript lines carry the page position of the strokes they came from
 * ("0.3120<TAB>text", the format Android writes too). A background run
 * re-recognises the strokes around the newest ink and then replaces the stored
 * lines in that part of the page, instead of adding a second reading of the
 * same words next to the first one.
 */

import { formatTranscriptLine, isCorrectedLine, parseTranscriptLine } from './searchInkAnchor'

/** Pages up to this many handwriting strokes are rebuilt as a whole. */
export const TRANSCRIPT_REBUILD_LIMIT = 360
/** Strokes before the last indexed one that an append run reads again. */
export const TRANSCRIPT_APPEND_TAIL = 24
/** Newest strokes read on a page above the rebuild limit. */
export const TRANSCRIPT_LARGE_WINDOW = 240
/** Vertical slack (page fraction) around the band a run re-reads. */
export const TRANSCRIPT_BAND_PAD = 0.02
/** A stored line with no stroke this close (page fraction) was erased. */
export const TRANSCRIPT_SUPPORT_RADIUS = 0.04
const TRANSCRIPT_LINE_LIMIT = 2_000

export type TranscriptEntry = { y: number; text: string }

export type TranscriptRunPlan = {
  /** `all`: read every stroke and replace the whole transcript. `band`: read one page band and replace its lines. */
  mode: 'all' | 'band'
  /** Index (among handwriting strokes) of the first stroke that counts as new. */
  recentStart: number
  /** Drop stored lines that no remaining stroke supports (erase on a large page). */
  prune: boolean
}

export const planTranscriptRun = (input: {
  strokeCount: number
  previousStrokeCount: number
  needsFullRebuild: boolean
  /** The stored transcript has lines without a page position. */
  hasUnpositionedLines: boolean
}): TranscriptRunPlan => {
  const { strokeCount, previousStrokeCount, needsFullRebuild, hasUnpositionedLines } = input
  const small = strokeCount <= TRANSCRIPT_REBUILD_LIMIT
  const appendOnly = !needsFullRebuild && strokeCount >= previousStrokeCount
  if (appendOnly && previousStrokeCount > 0) {
    // Old lines without a position cannot be replaced one by one: read the page once.
    if (small && hasUnpositionedLines) return { mode: 'all', recentStart: 0, prune: false }
    return { mode: 'band', recentStart: Math.max(0, previousStrokeCount - TRANSCRIPT_APPEND_TAIL), prune: false }
  }
  if (small) return { mode: 'all', recentStart: 0, prune: false }
  return { mode: 'band', recentStart: strokeCount - TRANSCRIPT_LARGE_WINDOW, prune: !appendOnly }
}

/**
 * Strokes a band run reads: every stroke whose centre lies in the page band
 * of the new strokes, so a replaced line is always re-read from all of its
 * strokes. Capped at the newest TRANSCRIPT_LARGE_WINDOW strokes of the band.
 */
export const bandStrokeIndexes = (
  centerYs: readonly number[],
  recentStart: number,
): { indexes: number[]; lo: number; hi: number } => {
  let lo = Number.POSITIVE_INFINITY
  let hi = Number.NEGATIVE_INFINITY
  for (let index = Math.max(0, recentStart); index < centerYs.length; index += 1) {
    const y = centerYs[index]
    if (y < lo) lo = y
    if (y > hi) hi = y
  }
  if (lo > hi) return { indexes: [], lo: 0, hi: 0 }
  const pick = (from: number, to: number) => {
    const found: number[] = []
    for (let index = 0; index < centerYs.length; index += 1) {
      if (centerYs[index] >= from && centerYs[index] <= to) found.push(index)
    }
    return found
  }
  let indexes = pick(lo - TRANSCRIPT_BAND_PAD, hi + TRANSCRIPT_BAND_PAD)
  if (indexes.length > TRANSCRIPT_REBUILD_LIMIT) {
    indexes = indexes.slice(-TRANSCRIPT_LARGE_WINDOW)
    lo = Number.POSITIVE_INFINITY
    hi = Number.NEGATIVE_INFINITY
    for (const index of indexes) {
      lo = Math.min(lo, centerYs[index])
      hi = Math.max(hi, centerYs[index])
    }
  }
  return { indexes, lo, hi }
}

export const hasUnpositionedTranscriptLines = (transcript: string) => (
  transcript.split('\n').some((line) => line.trim() && parseTranscriptLine(line).y === null)
)

const supported = (y: number, sortedStrokeYs: readonly number[]) => {
  let low = 0
  let high = sortedStrokeYs.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sortedStrokeYs[middle] < y - TRANSCRIPT_SUPPORT_RADIUS) low = middle + 1
    else high = middle
  }
  return low < sortedStrokeYs.length && sortedStrokeYs[low] <= y + TRANSCRIPT_SUPPORT_RADIUS
}

/** The new transcript text after a run. Positioned lines end up in page order. */
export const mergeTranscriptRun = (input: {
  existing: string
  fresh: readonly TranscriptEntry[]
  mode: 'all' | 'band'
  /** Page band the run re-read (mode `band`). */
  band?: { lo: number; hi: number }
  /** Centre y of every remaining handwriting stroke; enables pruning when given. */
  pruneToStrokeYs?: readonly number[]
}): string => {
  const { existing, fresh, mode, band, pruneToStrokeYs } = input
  const sortedYs = pruneToStrokeYs ? [...pruneToStrokeYs].sort((a, b) => a - b) : null
  const kept: Array<{ y: number | null; line: string }> = []
  if (mode === 'band') {
    for (const raw of existing.split('\n')) {
      const line = raw.trim()
      if (!line) continue
      const { y } = parseTranscriptLine(line)
      if (y !== null) {
        if (band && y >= band.lo - TRANSCRIPT_BAND_PAD && y <= band.hi + TRANSCRIPT_BAND_PAD) continue
        if (sortedYs && !supported(y, sortedYs)) continue
      }
      kept.push({ y, line })
    }
  }
  for (const entry of fresh) {
    const text = entry.text.replace(/\s+/gu, ' ').trim()
    if (text) kept.push({ y: entry.y, line: formatTranscriptLine(entry.y, text) })
  }
  const seen = new Set<string>()
  const unique = kept.filter(({ line }) => (seen.has(line) ? false : (seen.add(line), true)))
  const loose = unique.filter((item) => item.y === null)
  const positioned = unique.filter((item) => item.y !== null)
    .map((item, order) => ({ item, order }))
    .sort((a, b) => (a.item.y as number) - (b.item.y as number) || a.order - b.order)
    .map(({ item }) => item)
  return [...loose, ...positioned].slice(-TRANSCRIPT_LINE_LIMIT).map((item) => item.line).join('\n')
}

/** What a conversion of the whole page read. `whole` is false when it left out ink (crossed-out words, drawings). */
export type ConversionReading = { text: string; whole: boolean }

const wordsOf = (line: string) => parseTranscriptLine(line).text.toLocaleLowerCase('de-DE').match(/[\p{L}\p{N}]+/gu) ?? []

/** Lines most of whose words `text` does not have. */
const linesMissingIn = (lines: readonly string[], text: string) => {
  const known = new Set(wordsOf(text.replace(/\s+/gu, ' ')))
  return lines.filter((line) => {
    const own = wordsOf(line)
    return own.filter((word) => !known.has(word)).length * 2 > own.length
  })
}

/**
 * The transcript after a converted text was inserted. A conversion of the whole page replaces it, except the lines the
 * user corrected. Two things stay, since their ink is still on the page: lines the user took out of the text before
 * inserting it, and stored lines the conversion left out. A selection read only some strokes: every stored line stays.
 */
export const transcriptAfterConversion = (previous: string, converted: string, scope: 'page' | 'selection', reading?: ConversionReading): string => {
  const stored = previous.split('\n')
  if (scope === 'selection') return (stored.includes(converted) ? [previous] : [previous, converted]).filter(Boolean).join('\n')
  const all = `${reading?.text ?? ''} ${converted}`
  const written = (text = '') => text.split('\n').map((line) => line.trim()).filter(Boolean)
  const read = written(reading?.text)
  return [
    ...stored.filter((line) => isCorrectedLine(line) || (reading?.whole === false && linesMissingIn([line], all).length > 0)),
    converted,
    // As many lines as before: words were corrected, no line was taken out.
    ...(read.length === written(converted).length ? [] : linesMissingIn(read, converted)),
  ].filter(Boolean).join('\n')
}
