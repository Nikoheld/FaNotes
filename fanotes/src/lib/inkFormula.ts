/**
 * Formula lines in the ink recognizer.
 *
 * The German/English character language model and the dictionary bonus pull digits and operators
 * towards words: on the evaluation set the plain model reading of `x = (5 + 3) / 2` was
 * `X=5+ 3/2`, the language-model reading `X=Bt 3/2`. A line whose model reading looks like a
 * formula is therefore decoded from the model alone, and raised digits become exponents.
 */

/** Decoder settings for formula lines: the model's own reading, no word preferences. */
export const FORMULA_DECODER = { lmWeight: 0, wordBonus: 0, unknownWordPenalty: 0, insertionBonus: 0 } as const

const DIGIT = /\p{Nd}/gu
const LONG_WORD = /\p{L}{4,}/gu
/** An operator with an operand on both sides (spaces allowed): `3 + 4`, `2x×5`, `(a+b)`. */
const BINARY_OPERATION = /[\p{L}\p{Nd})²³]\s*[+×÷*<>^]\s*(?=[\p{L}\p{Nd}(])/gu
/** Times, dates and ranges in ordinary notes: `14/15 Uhr`, `12.3.`, `07:45`, `8-12`, `1/30`. */
const TIME_OR_DATE = /\p{Nd}{1,2}\s*[/:.-]\s*\p{Nd}{1,2}\.?\s*(?:Uhr|h)\b|\b\p{Nd}{1,2}\.\p{Nd}{1,2}\.|\b\p{Nd}{1,2}:\p{Nd}{2}\b|\b\p{Nd}{1,2}\s*-\s*\p{Nd}{1,2}\b|\b\p{Nd}{1,2}\/\p{Nd}{1,2}\b|\b\p{Nd}{1,2}\s*Uhr\b/u

/**
 * True for a model (greedy) reading that is a formula. An equation (`=`) qualifies with at most one
 * word of four or more letters (`Lösung: x = 4`). Without `=`, a line needs at least two operations
 * between operands (`3 + 4 × 5`), no word of four or more letters and no time, date or range: a
 * short note such as `Bus 31 + 32`, `Tag 1/30` or `Am 12.3. um 14/15 Uhr` keeps the language model.
 */
export const inkFormulaReading = (greedy: string) => {
  const text = greedy.trim()
  if (!text) return false
  const digits = text.match(DIGIT)?.length ?? 0
  const longWords = text.match(LONG_WORD)?.length ?? 0
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (longWords > 1) return false
  if (text.includes('=')) return (longWords === 0 || digits >= 1) && letters <= Math.max(6, text.length * 0.5)
  if (longWords > 0 || TIME_OR_DATE.test(text)) return false
  const operations = text.match(BINARY_OPERATION)?.length ?? 0
  return operations >= 2 && digits >= 2
}

const SUPERSCRIPT: Record<string, string> = { '2': '²', z: '²', Z: '²', '3': '³' }
/** What may follow an exponent: an operator, a closing bracket, a space or the end of the line. */
const AFTER_EXPONENT = /^(?:$|[\s=+×÷*/<>)\]-])/u

/**
 * Index → replacement for characters written as exponents: a digit 2–9 (or a `z` read for a small
 * `2`) after a letter, digit or `)` and before an operator, a space or the line end, clearly above
 * the line's baseline and smaller than the other characters. `1` and `0` never become exponents.
 * `boxes` are page boxes `[minX, minY, maxX, maxY]` per character (NaN when unknown).
 */
export const raisedExponentIndexes = (chars: readonly string[], boxes: ArrayLike<number>) => {
  const bottoms: number[] = []
  const heights: number[] = []
  chars.forEach((char, index) => {
    const bottom = boxes[index * 4 + 3]
    const top = boxes[index * 4 + 1]
    if (/[\p{L}\p{Nd}]/u.test(char) && Number.isFinite(bottom) && Number.isFinite(top)) {
      bottoms.push(bottom)
      heights.push(bottom - top)
    }
  })
  if (bottoms.length < 3) return new Map<number, string>()
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const baseline = median(bottoms)
  const height = Math.max(1e-6, median(heights))
  const out = new Map<number, string>()
  chars.forEach((char, index) => {
    // Never `1` (a hyphen or a flag stroke merged into it looks raised) and never `0`.
    if (!/^[2-9zZ]$/u.test(char) || index === 0) return
    if (!/[\p{L}\p{Nd})]/u.test(chars[index - 1])) return
    if (!AFTER_EXPONENT.test(chars.slice(index + 1).join(''))) return
    const top = boxes[index * 4 + 1]
    const bottom = boxes[index * 4 + 3]
    if (!Number.isFinite(top) || !Number.isFinite(bottom)) return
    const raised = baseline - bottom > height * 0.3
    const small = bottom - top < height * 0.85
    if (!raised || !small) return
    out.set(index, SUPERSCRIPT[char] ?? `^${char}`)
  })
  return out
}

type FramedChar = { char: string; startFrame: number; endFrame: number }

const NUMBER = /\p{Nd}(?:[\p{Nd}.,:/'-]*\p{Nd})?/gu

/**
 * Numbers the language model turned into letters, restored from the model's own reading.
 *
 * `plain` is the line decoded without language model (`FORMULA_DECODER`) from the same model
 * output as `read`. Every number of at least two digits in `plain` replaces the characters of
 * `read` over the same frames when those contain a letter and do not form a known word
 * (`Um 07:45 Uhr` read as `Um ot:As Uhr`). Returns null when nothing changes.
 */
export const restoredNumbers = <T extends FramedChar>(
  read: readonly T[],
  plain: readonly T[],
  known: (word: string) => boolean,
): T[] | null => {
  const plainText = plain.map((character) => character.char).join('')
  const offsets: number[] = []
  plain.forEach((character, index) => {
    for (let unit = 0; unit < character.char.length; unit += 1) offsets.push(index)
  })
  let out = [...read]
  let changed = false
  for (const match of plainText.matchAll(NUMBER)) {
    const digits = match[0].match(/\p{Nd}/gu)?.length ?? 0
    if (digits < 2) continue
    const first = offsets[match.index]
    const last = offsets[match.index + match[0].length - 1]
    const start = plain[first].startFrame
    const end = plain[last].endFrame
    const overlapping = out
      .map((character, index) => ({ character, index }))
      .filter(({ character }) => character.char !== ' ' && character.endFrame > start && character.startFrame < end)
    if (!overlapping.length) continue
    const from = overlapping[0].index
    const to = overlapping[overlapping.length - 1].index
    const covered = out.slice(from, to + 1).map((character) => character.char).join('')
    if (!/\p{L}/u.test(covered)) continue
    // The covered letters together with the rest of their word must not be a known word.
    let wordStart = from
    while (wordStart > 0 && /\p{L}/u.test(out[wordStart - 1].char)) wordStart -= 1
    let wordEnd = to
    while (wordEnd < out.length - 1 && /\p{L}/u.test(out[wordEnd + 1].char)) wordEnd += 1
    const word = out.slice(wordStart, wordEnd + 1).map((character) => character.char).join('')
    if (/^\p{L}+$/u.test(word) && known(word)) continue
    out = [...out.slice(0, from), ...plain.slice(first, last + 1), ...out.slice(to + 1)]
    changed = true
  }
  return changed ? out : null
}

/**
 * True for a page of worked steps: at least four lines read as formulas, and most of the page is. The glyph recognizer takes
 * one formula, not a page of them, so such a page is text in automatic mode; a single formula or a short equation stays math.
 */
export const readsAsSteps = (ink: { confidence: number; lines: ReadonlyArray<{ formula?: boolean }> }) => {
  const steps = ink.lines.filter((line) => line.formula).length
  return ink.confidence >= 55 && steps >= 4 && steps * 2 >= ink.lines.length
}
