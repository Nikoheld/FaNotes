/**
 * What the search knows about a handwritten page: the whole page read by the line model, one entry per written line.
 *
 * The reading goes into a store on this device (`electron/ink-readings.cjs`, `InkReadingStore.kt`), keyed by the ink it
 * was made from. The note's own `searchTranscript` gets it only together with ink the user changed (`mergeReadLines`),
 * and words the user corrected in the margin win over every new reading.
 *
 * Shared with the Android app: `recognitionHost/main.ts` runs `readPageLines` there; `PageReading.kt` is the Kotlin twin
 * of the rest and `scripts/fixtures/page-reading-cases.json` holds both to the same results.
 */
import type { InkRecognitionResult } from './inkRecognition'
import { estimatedLineY, isCorrectedLine, parseTranscriptLine } from './searchInkAnchor'
import { TRANSCRIPT_SUPPORT_RADIUS } from './transcriptUpdate'

/** Goes up when the reading gets better: a page read by an older reader is read again when its note is opened. */
export const SEARCH_READER_VERSION = 1

/** `y`: centre of the written line, `half`: half its height, both as a fraction of the page. */
export type ReadLine = { y: number; half: number; text: string }

export const readPageLines = (reading: Pick<InkRecognitionResult, 'lines'>): ReadLine[] => reading.lines
  .map((line) => ({ y: line.bbox[1] + line.bbox[3] / 2, half: line.bbox[3] / 2, text: line.text.replace(/\s+/gu, ' ').trim() }))
  .filter((line) => line.text)

const clampY = (y: number) => Math.min(1, Math.max(0, y))
/** Line `at` of `lines` as one the user corrected; a line without a position gets the one its neighbours give it. */
export const markCorrectedLine = (lines: readonly string[], at: number) => {
  const written = lines.map((line, index) => ({ index, ...parseTranscriptLine(line) })).filter((line) => line.text)
  const own = written.findIndex((line) => line.index === at)
  return own < 0 ? lines[at] : `${clampY(estimatedLineY(written, own)).toFixed(5)}\t${written[own].text}`
}

const words = (text: string) => text.toLocaleLowerCase('de-DE').match(/[\p{L}\p{N}]+/gu) ?? []

/** Pairs of equal words of two lines, in order (longest common subsequence). */
const commonWords = (left: string[], right: string[]) => {
  const best = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1))
  for (let a = left.length - 1; a >= 0; a -= 1) {
    for (let b = right.length - 1; b >= 0; b -= 1) best[a][b] = left[a] === right[b] ? best[a + 1][b + 1] + 1 : Math.max(best[a + 1][b], best[a][b + 1])
  }
  const pairs: Array<[number, number]> = []
  for (let a = 0, b = 0; a < left.length && b < right.length;) {
    if (left[a] === right[b]) { pairs.push([a, b]); a += 1; b += 1 } else if (best[a + 1][b] >= best[a][b + 1]) a += 1
    else b += 1
  }
  return pairs
}

/** The corrected line with the words that were written onto it since. */
export const correctedWithNewWords = (corrected: string, read: string) => {
  const own = corrected.split(/\s+/u).filter(Boolean)
  const fresh = read.split(/\s+/u).filter(Boolean)
  const plain = (word: string) => words(word).join('')
  const pairs: Array<[number, number]> = [...commonWords(own.map(plain), fresh.map(plain)), [own.length, fresh.length]]
  const out: string[] = []
  let a = 0
  let b = 0
  for (const [nextA, nextB] of pairs) {
    const kept = own.slice(a, nextA)
    out.push(...kept)
    // The new reading of the corrected words themselves is dropped; what is clearly longer than they are was written later.
    const length = plain(kept.join('')).length
    let skip = b
    for (let read = 0; skip < nextB && kept.length > 0 && read < length - 1; skip += 1) read += plain(fresh[skip]).length
    out.push(...fresh.slice(skip, nextB))
    if (nextA < own.length) out.push(own[nextA])
    a = nextA + 1
    b = nextB + 1
  }
  return out.join(' ')
}

/**
 * Stored positions are fractions of the page as it was then; a page that grew since has the same line higher up. Lines
 * that read the same now tell how the page moved.
 */
const positionMap = (stored: Array<{ y: number; text: string }>, fresh: readonly ReadLine[]) => {
  const pairs: Array<[number, number]> = []
  let from = 0
  for (const line of stored) {
    const own = words(line.text)
    if (own.join('').length < 6) continue
    for (let at = from; at < fresh.length; at += 1) {
      const other = words(fresh[at].text)
      if (commonWords(own, other).length < 0.6 * Math.max(own.length, other.length)) continue
      pairs.push([line.y, fresh[at].y])
      from = at + 1
      break
    }
  }
  if (!pairs.length) return (y: number) => y
  const [firstOld, firstNew] = pairs[0]
  const [lastOld, lastNew] = pairs[pairs.length - 1]
  if (lastOld - firstOld < 0.05) return (y: number) => (firstOld > 0 ? y * (firstNew / firstOld) : y)
  const scale = (lastNew - firstNew) / (lastOld - firstOld)
  return (y: number) => firstNew + (y - firstOld) * scale
}

/**
 * The note's transcript after the page was read: the read lines, except where the user corrected a line. A corrected
 * line goes only when its ink is gone. `strokeYs`: centre of every handwriting stroke.
 *
 * Corrections made before lines were marked: the correction also went into the personal dictionary, so a line of the note
 * with such a word (`personal`) that the new reading does not have counts as corrected too.
 */
export const mergeReadLines = (existing: string, fresh: readonly ReadLine[], strokeYs: readonly number[], personal?: ReadonlySet<string>): string => {
  /** Spelled as the personal dictionary keeps words. */
  const listed = (text: string) => words(text).map((word) => word.replaceAll('ß', 'ss'))
  const read = new Set(personal?.size ? listed(fresh.map((line) => line.text).join(' ')) : [])
  const correctedBefore = (text: string) => Boolean(personal?.size) && !text.includes('\\') && listed(text).some((word) => personal!.has(word) && !read.has(word))
  const stored = existing.split('\n').map((line) => line.trim()).filter(Boolean)
    .map((line) => ({ line, ...parseTranscriptLine(line) }))
    .map(({ line, y, text }) => ({ y, text, corrected: isCorrectedLine(line) || correctedBefore(text) }))
    .filter((line): line is { y: number; text: string; corrected: boolean } => line.y !== null && Boolean(line.text))
  const out = fresh.map((line) => ({ y: line.y, text: line.text, corrected: false }))
  if (stored.some((line) => line.corrected)) {
    const moved = positionMap(stored, fresh)
    const taken = new Set<number>()
    for (const line of stored) {
      if (!line.corrected) continue
      const y = clampY(moved(line.y))
      let best = -1
      for (let at = 0; at < fresh.length; at += 1) {
        const far = Math.abs(fresh[at].y - y)
        if (!taken.has(at) && far <= Math.max(fresh[at].half, 0.004) && (best < 0 || far < Math.abs(fresh[best].y - y))) best = at
      }
      if (best >= 0) {
        taken.add(best)
        out[best] = { y: fresh[best].y, text: correctedWithNewWords(line.text, fresh[best].text), corrected: true }
      } else if (strokeYs.some((stroke) => Math.abs(stroke - y) <= TRANSCRIPT_SUPPORT_RADIUS)) out.push({ y, text: line.text, corrected: true })
    }
  }
  return out.sort((left, right) => left.y - right.y).slice(0, 2_000).map((line) => `${clampY(line.y).toFixed(line.corrected ? 5 : 4)}\t${line.text}`).join('\n')
}

/**
 * What the search looks through: the reading of this device's store, then the lines of the note that say something
 * else (a corrected word, a formula, a reading of another device).
 */
export const searchableTranscript = (stored: string, reading: string | null): string => {
  if (!reading?.trim()) return stored
  const known = new Set(words(reading.split('\n').map((line) => parseTranscriptLine(line).text).join(' ')))
  const extra = stored.split('\n').filter((line) => {
    const own = words(parseTranscriptLine(line).text)
    return own.length > 0 && own.some((word) => !known.has(word))
  })
  return [reading, ...extra].join('\n')
}
