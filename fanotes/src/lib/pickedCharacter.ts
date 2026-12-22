// Picking another reading for one character on the conversion card, when the text there is no longer the plain reading:
// the user typed in it, or crossed-out words were read too. Only the place of that character changes.
import { minimalReplacement } from './textReplacement'

type Token = { text: string; start: number; end: number }

/** Words, numbers with their point or comma, LaTeX commands and single signs. Spaces and line ends separate only. */
const tokensOf = (text: string): Token[] => [...text.matchAll(/\\\p{L}+|\\\S|\p{N}+(?:[.,:]\p{N}+)*|[\p{L}\p{M}]+|\S/gu)]
  .map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }))

/** Above this many pairs only the part of the texts that differs is compared. */
const MAX_PAIRS = 4_000_000

/**
 * For every token of `first` the tokens of `second` it can be, over all alignments that keep the most tokens. More than one
 * means the place is not clear. Null when the texts are too long to tell.
 */
const alignment = (first: Token[], second: Token[]): ((index: number) => number[]) | null => {
  let [lead, tail] = [0, 0]
  if (first.length * second.length > MAX_PAIRS) {
    const shorter = Math.min(first.length, second.length)
    while (lead < shorter && first[lead].text === second[lead].text) lead += 1
    while (tail < shorter && first[first.length - 1 - tail].text === second[second.length - 1 - tail].text) tail += 1
    // Where the equal start and the equal end overlap, the place could be either.
    ;[lead, tail] = [Math.max(0, Math.min(lead, shorter - tail)), Math.max(0, Math.min(tail, shorter - lead))]
  }
  const a = first.slice(lead, first.length - tail)
  const b = second.slice(lead, second.length - tail)
  if (a.length * b.length > MAX_PAIRS) return null
  const width = b.length + 1
  const before = new Uint16Array((a.length + 1) * width)
  const behind = new Uint16Array((a.length + 1) * width)
  for (let i = 0; i < a.length; i += 1) for (let j = 0; j < b.length; j += 1) {
    before[(i + 1) * width + j + 1] = a[i].text === b[j].text ? before[i * width + j] + 1 : Math.max(before[i * width + j + 1], before[(i + 1) * width + j])
  }
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) {
    behind[i * width + j] = a[i].text === b[j].text ? behind[(i + 1) * width + j + 1] + 1 : Math.max(behind[(i + 1) * width + j], behind[i * width + j + 1])
  }
  const most = behind[0]
  return (index) => {
    if (index < lead) return [index]
    if (index >= first.length - tail) return [second.length - first.length + index]
    const i = index - lead
    return b.flatMap((token, j) => (token.text === a[i].text && before[i * width + j] + 1 + behind[(i + 1) * width + j + 1] === most ? [j + lead] : []))
  }
}

/** Where `from`..`to` of `word` is in `changed`, the same word after typing in it. Null when that very place changed or is not clear. */
const placeInWord = (word: string, changed: string, from: number, to: number): number | null => {
  const shorter = Math.min(word.length, changed.length)
  let [lead, tail] = [0, 0]
  while (lead < shorter && word[lead] === changed[lead]) lead += 1
  while (tail < shorter && word[word.length - 1 - tail] === changed[changed.length - 1 - tail]) tail += 1
  const places = [...to <= lead ? [from] : [], ...from >= word.length - tail ? [from + changed.length - word.length] : []]
  return new Set(places).size === 1 ? places[0] : null
}

/**
 * `shown` with the change that turns `before` (the reading) into `after` (the reading with the picked character).
 * Null when the user changed that very place, or when it could be more than one: then their text stays.
 */
export const placePickedCharacter = (before: string, after: string, shown: string): string | null => {
  if (shown === before) return after
  const picked = minimalReplacement(before, after)
  const [read, now] = [tokensOf(before), tokensOf(shown)]
  const touched = read.flatMap((token, index) => (
    (picked.from === picked.to ? token.start <= picked.from && token.end >= picked.to : token.start < picked.to && token.end > picked.from) ? [index] : []))
  const placesOf = touched.length ? alignment(read, now) : null
  if (!placesOf) return null
  const put = (from: number, to: number) => shown.slice(0, from) + picked.insert + shown.slice(to)
  const places = touched.map(placesOf)
  const [start, end] = [touched[0], touched[touched.length - 1]]
  if (places.every((list, index) => list.length === 1 && list[0] === places[0][0] + index)) {
    const [first, last] = [now[places[0][0]], now[places[places.length - 1][0]]]
    return put(first.start + picked.from - read[start].start, last.end - (read[end].end - picked.to))
  }
  // The word itself was changed: it is the only one between its two neighbours.
  if (start !== end || places[0].length) return null
  const left = start === 0 ? [-1] : placesOf(start - 1)
  const right = start === read.length - 1 ? [now.length] : placesOf(start + 1)
  if (left.length !== 1 || right.length !== 1 || right[0] - left[0] !== 2) return null
  const word = now[left[0] + 1]
  const at = placeInWord(read[start].text, word.text, picked.from - read[start].start, picked.to - read[start].start)
  return at === null ? null : put(word.start + at, word.start + at + picked.to - picked.from)
}

/**
 * The text of the card before and after a pick. A formula shows LaTeX; when the pick makes its only sign a letter, the card
 * becomes text, and only the text behind the pick is a plain letter.
 */
export const pickedCardTexts = <T>(tokens: T[], next: T[], card: { math: boolean; becomesText: boolean }, format: { latex: (list: T[]) => string; sentence: (list: T[]) => string }) => ({
  before: (card.math ? format.latex : format.sentence)(tokens),
  after: (card.math && !card.becomesText ? format.latex : format.sentence)(next),
})
