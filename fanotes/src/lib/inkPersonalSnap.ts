/**
 * The writer's own vocabulary in the ink recognizer.
 *
 * Words from corrected conversions (and the GlyphenWerk prompts) only got a small bonus when the
 * beam search happened to spell them exactly, so a name such as `Alpenquai` written once and
 * corrected was still read `Alpenowi` the next time. Here every unknown word, and every pair of
 * neighbouring words (the model splits long words), is compared with the personal vocabulary; close
 * candidates are then checked against the line model itself (CTC loss of the whole line with the
 * candidate) by the caller, so a personal word only wins where the ink supports it.
 */
import { foldInkWord } from './inkWidthChoice'

export type PersonalCandidate = {
  /** Code-unit offsets of the replaced span in the line text. */
  start: number
  end: number
  from: string
  to: string
  distance: number
}

const editDistance = (left: string, right: string, limit: number) => {
  const a = [...left]
  const b = [...right]
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    let best = i
    for (let j = 1; j <= b.length; j += 1) {
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]))
      current.push(value)
      best = Math.min(best, value)
    }
    if (best > limit) return limit + 1
    previous = current
  }
  return previous[b.length]
}

/** Edits allowed between a reading and a personal word of `length` letters. */
const allowed = (length: number) => (length >= 9 ? 3 : length >= 6 ? 2 : length >= 4 ? 1 : 0)

const LETTERS = /\p{L}+/gu

/**
 * Personal words close to an unknown word or to two neighbouring words of `text` (joined without
 * the space), best first, at most `limit`. `known` says whether a word is in the dictionary or
 * already personal.
 */
export const personalCandidates = (
  text: string,
  personal: readonly string[],
  known: (word: string) => boolean,
  limit = 8,
): PersonalCandidate[] => {
  if (!personal.length) return []
  const words = [...text.matchAll(LETTERS)].map((match) => ({ word: match[0], start: match.index!, end: match.index! + match[0].length }))
  const spans: Array<{ start: number; end: number; from: string; folded: string }> = []
  words.forEach((word, index) => {
    if (!known(word.word)) spans.push({ start: word.start, end: word.end, from: word.word, folded: foldInkWord(word.word) })
    const next = words[index + 1]
    if (next && /^\s+$/u.test(text.slice(word.end, next.start)) && (!known(word.word) || !known(next.word))) {
      spans.push({ start: word.start, end: next.end, from: text.slice(word.start, next.end), folded: foldInkWord(word.word + next.word) })
    }
  })
  const out: PersonalCandidate[] = []
  for (const span of spans) {
    const length = [...span.folded].length
    const maximum = allowed(length)
    if (!maximum) continue
    for (const entry of personal) {
      const folded = foldInkWord(entry)
      if ([...folded].length < 4 || folded === span.folded) continue
      const distance = editDistance(span.folded, folded, maximum)
      if (distance > maximum || distance > allowed([...folded].length)) continue
      const letters = [...entry]
      if (/^\p{Lu}/u.test(span.from)) letters[0] = letters[0].toUpperCase()
      out.push({ start: span.start, end: span.end, from: span.from, to: letters.join(''), distance })
    }
  }
  return out.sort((a, b) => a.distance - b.distance).slice(0, limit)
}

/**
 * `characters` with the characters of text offsets `[start, end)` replaced by `to`, reusing the
 * frames of the replaced characters in order (the last one repeats). Requires the text to be the
 * characters joined.
 */
export const replaceCharacterSpan = <T extends { char: string }>(characters: readonly T[], start: number, end: number, to: string): T[] | null => {
  let offset = 0
  let first = -1
  let last = -1
  characters.forEach((character, index) => {
    if (offset >= start && offset < end) {
      if (first < 0) first = index
      last = index
    }
    offset += character.char.length
  })
  if (first < 0) return null
  const source = characters.slice(first, last + 1)
  const letters = [...to]
  const replaced = letters.map((char, index) => ({
    ...source[Math.min(source.length - 1, Math.floor((index * source.length) / letters.length))],
    char,
  }))
  return [...characters.slice(0, first), ...replaced, ...characters.slice(last + 1)]
}
