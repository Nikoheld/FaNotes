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

const OPERATOR = /[=+×÷*/<>^²³]/gu
const DIGIT = /\p{Nd}/gu
const LONG_WORD = /\p{L}{4,}/gu

/**
 * True for a model (greedy) reading that is a formula: an equation or operators with digits, and at
 * most one word of four or more letters (`Lösung: x = 4` still counts; a sentence does not).
 */
export const inkFormulaReading = (greedy: string) => {
  const text = greedy.trim()
  if (!text) return false
  const operators = text.match(OPERATOR)?.length ?? 0
  const digits = text.match(DIGIT)?.length ?? 0
  const longWords = text.match(LONG_WORD)?.length ?? 0
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (longWords > 1) return false
  if (text.includes('=')) return (longWords === 0 || digits >= 1) && letters <= Math.max(6, text.length * 0.5)
  return operators >= 1 && digits >= 2 && longWords === 0
}

const SUPERSCRIPT: Record<string, string> = { '2': '²', z: '²', Z: '²', '3': '³' }

/**
 * Index → replacement for characters written as exponents: a digit (or a `z` read for a small `2`)
 * after a letter, digit or `)`, clearly above the line's baseline and smaller than the other
 * characters. `boxes` are page boxes `[minX, minY, maxX, maxY]` per character (NaN when unknown).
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
    if (!/^[0-9zZ]$/u.test(char) || index === 0) return
    if (!/[\p{L}\p{Nd})]/u.test(chars[index - 1])) return
    const top = boxes[index * 4 + 1]
    const bottom = boxes[index * 4 + 3]
    if (!Number.isFinite(top) || !Number.isFinite(bottom)) return
    const raised = baseline - bottom > height * 0.3
    const small = bottom - top < height * 0.85
    if (!raised || !small) return
    if (/[zZ]/u.test(char) && !/[\p{L}\p{Nd})]/u.test(chars[index - 1])) return
    out.set(index, SUPERSCRIPT[char] ?? `^${char}`)
  })
  return out
}
