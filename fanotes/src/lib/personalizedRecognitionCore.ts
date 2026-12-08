/**
 * Helpers shared by the personalized text, raster and line recognizers.
 *
 * The three modules used to carry private copies of the same lexicon lookup,
 * known-word ratio, locale folding, whitespace-free character counts, `clamp`
 * and `median`. They drifted apart in spelling only (`'de'` vs `'de-CH'` give
 * identical results for letters), so every copy is replaced by the single
 * definition here. Keep this module free of recognition heuristics: it holds
 * only pure, language-aware primitives, pinned by
 * scripts/check-personalized-recognition-core.mjs.
 */
import { ENGLISH_COMMON_WORDS } from '../../../src/data/englishLanguage'
import { GERMAN_COMMON_WORDS } from '../../../src/data/germanLanguage'
import type { RecognitionLanguage } from '../../../src/lib/recognition'
import { normalizeGermanSharpS } from '../../../src/lib/orthography'
import { isExtendedNeuralContextWord } from './neuralWordContext'

/** Small hand-curated lexicon of frequent words per recognition language. */
export const COMMON_WORDS: Record<RecognitionLanguage, ReadonlySet<string>> = {
  de: GERMAN_COMMON_WORDS,
  en: ENGLISH_COMMON_WORDS,
}

export const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value))

export const median = (values: readonly number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Locale used for every case fold of recognised text. */
export const recognitionLocale = (language: RecognitionLanguage) => (
  language === 'de' ? 'de-CH' : 'en-US'
)

export const lowerCaseForLanguage = (value: string, language: RecognitionLanguage) => (
  value.toLocaleLowerCase(recognitionLocale(language))
)

/** True for a lower-case word of the common lexicon. */
export const isCommonWord = (lowerWord: string, language: RecognitionLanguage) => (
  COMMON_WORDS[language].has(lowerWord)
)

/** Common lexicon or the extended spelling vocabulary (lower-case input). */
export const isKnownWord = (lowerWord: string, language: RecognitionLanguage) => (
  COMMON_WORDS[language].has(lowerWord) || isExtendedNeuralContextWord(lowerWord, language)
)

/** Number of characters that are not whitespace (code points, not UTF-16 units). */
export const visibleCharacterCount = (value: string) => {
  let count = 0
  for (const character of value) if (!/\s/u.test(character)) count += 1
  return count
}

/** Share of the words (two or more letters) of `value` that are known words. */
export const knownWordRatio = (value: string, language: RecognitionLanguage) => {
  const words = lowerCaseForLanguage(normalizeGermanSharpS(value), language)
    .match(language === 'de' ? /[a-zäöü]{2,}/giu : /[a-z]{2,}/giu) ?? []
  if (!words.length) return 0
  return words.filter((word) => isKnownWord(word, language)).length / words.length
}

const commonWordsByLength = new Map<string, string[]>()

/**
 * Common-lexicon words with exactly `length` code points, in lexicon order.
 * The long-word repair of the dictionary stage asked for this list once per
 * word by copying and filtering the whole lexicon; the buckets are built once.
 */
export const commonWordsOfLength = (
  language: RecognitionLanguage,
  length: number,
): readonly string[] => {
  const key = `${language}:${length}`
  let bucket = commonWordsByLength.get(key)
  if (!bucket) {
    bucket = []
    for (const word of COMMON_WORDS[language]) {
      if (Array.from(word).length === length) bucket.push(word)
    }
    commonWordsByLength.set(key, bucket)
  }
  return bucket
}
