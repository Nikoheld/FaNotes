// The same edit can reach a note by two routes (a live session and a recovered file); it must then be there once. Two
// people typing the same short thing at the same place ("e", ".", "- ", a digit) is far more common, and dropping one of
// those loses real text, so only a long match counts as the same edit, cut between words. A short repeat goes the
// ordinary merge way: a doubled character is better than a lost one.

/** Characters an insert needs before it can count as the same edit as another. */
export const SAME_EDIT_MIN_CHARS = 8

const WORD = /[\p{L}\p{N}_]/u

/** True when `text` is cut at `at` between words, not inside one. */
export const wordBoundary = (text: string, at: number) => at <= 0 || at >= text.length || !(WORD.test(text[at - 1]) && WORD.test(text[at]))

/**
 * Where `part` is the same edit as the start or the end of `whole`: 'start', 'end' or null. It has to be at least
 * SAME_EDIT_MIN_CHARS long and end (or begin) where a word ends in `whole`.
 */
export const sameEditAt = (whole: string, part: string): 'start' | 'end' | null => {
  if (part.length < SAME_EDIT_MIN_CHARS) return null
  if (whole.startsWith(part) && wordBoundary(whole, part.length)) return 'start'
  if (whole.endsWith(part) && wordBoundary(whole, whole.length - part.length)) return 'end'
  return null
}
