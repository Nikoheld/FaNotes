import {
  GERMAN_COMMON_BIGRAMS,
  GERMAN_COMMON_TRIGRAMS,
  GERMAN_COMMON_WORDS,
} from '../../data/germanLanguage'
import {
  ENGLISH_COMMON_BIGRAMS,
  ENGLISH_COMMON_TRIGRAMS,
  ENGLISH_COMMON_WORDS,
} from '../../data/englishLanguage'
import { normalizeGermanSharpS } from '../orthography'
import type { RecognitionLanguage } from '../recognition'

const wordRanks = (words: Set<string>) => new Map(
  [...words].map((word, index, entries) => [word, 1 - index / Math.max(1, entries.length - 1)]),
)

const wordPrefixes = (words: Set<string>) => {
  const prefixes = new Set<string>()
  words.forEach((word) => {
    for (let length = 2; length <= word.length; length += 1) prefixes.add(word.slice(0, length))
  })
  return prefixes
}

export const LANGUAGE_PROFILES = {
  de: {
    locale: 'de',
    words: GERMAN_COMMON_WORDS,
    ranks: wordRanks(GERMAN_COMMON_WORDS),
    prefixes: wordPrefixes(GERMAN_COMMON_WORDS),
    bigrams: GERMAN_COMMON_BIGRAMS,
    trigrams: GERMAN_COMMON_TRIGRAMS,
  },
  en: {
    locale: 'en',
    words: ENGLISH_COMMON_WORDS,
    ranks: wordRanks(ENGLISH_COMMON_WORDS),
    prefixes: wordPrefixes(ENGLISH_COMMON_WORDS),
    bigrams: ENGLISH_COMMON_BIGRAMS,
    trigrams: ENGLISH_COMMON_TRIGRAMS,
  },
} satisfies Record<RecognitionLanguage, {
  locale: string
  words: Set<string>
  ranks: Map<string, number>
  prefixes: Set<string>
  bigrams: Set<string>
  trigrams: Set<string>
}>

type RecognitionWordMembership = (word: string) => boolean
type RecognitionWordCandidateProvider = (length: number) => readonly string[]
export const installedRecognitionWordMembership: Record<RecognitionLanguage, RecognitionWordMembership | null> = {
  de: null,
  en: null,
}
export const installedRecognitionWordCandidateProvider: Record<RecognitionLanguage, RecognitionWordCandidateProvider | null> = {
  de: null,
  en: null,
}
export const installedRecognitionProperNameMembership: Record<RecognitionLanguage, RecognitionWordMembership | null> = {
  de: null,
  en: null,
}

/**
 * Connects the exhaustive, lazily loaded FaNotes spelling vocabulary to the
 * classical handwriting beam without copying its 380k strings or delaying
 * application startup.
 */
export const installRecognitionWordMembership = (
  language: RecognitionLanguage,
  membership: RecognitionWordMembership | null,
) => {
  installedRecognitionWordMembership[language] = membership
}

/** Shares the lazily loaded, length-indexed spelling vocabulary with the classical beam. */
export const installRecognitionWordCandidateProvider = (
  language: RecognitionLanguage,
  provider: RecognitionWordCandidateProvider | null,
) => {
  installedRecognitionWordCandidateProvider[language] = provider
}

/** Installs a local corpus of canonical title-case names for OCR only. */
export const installRecognitionProperNameMembership = (
  language: RecognitionLanguage,
  membership: RecognitionWordMembership | null,
) => {
  installedRecognitionProperNameMembership[language] = membership
}

export const normalizedWord = (value: string, language: RecognitionLanguage) => {
  const lower = normalizeGermanSharpS(value).toLocaleLowerCase(LANGUAGE_PROFILES[language].locale)
  return language === 'de'
    ? lower.replace(/^[^a-zäöü]+|[^a-zäöü]+$/giu, '')
    : lower.replace(/^[^a-z]+|[^a-z]+$/giu, '')
}

export const languageTransitionScore = (
  value: string,
  next: string,
  position: number,
  language: RecognitionLanguage,
) => {
  if (!/^\p{L}$/u.test(next)) return 0
  const profile = LANGUAGE_PROFILES[language]
  const lowerNext = next.toLocaleLowerCase(profile.locale)
  const lower = `${value}${lowerNext}`.toLocaleLowerCase(profile.locale)
  let score = 0
  const pair = lower.slice(-2)
  const triple = lower.slice(-3)
  if (profile.bigrams.has(pair)) score += 0.105
  if (profile.trigrams.has(triple)) score += 0.17
  if (lower.length >= 2) score += profile.prefixes.has(lower)
    ? Math.min(0.32, 0.17 + lower.length * 0.035)
    : -0.055
  if (position > 0 && next === next.toLocaleUpperCase(profile.locale) && next !== lowerNext) score -= 0.22
  return score
}

export const lexicalWordEvidence = (value: string, language: RecognitionLanguage) => {
  const word = normalizedWord(value, language)
  const profile = LANGUAGE_PROFILES[language]
  const installedKnownWord = installedRecognitionWordMembership[language]?.(word) === true
  if (installedKnownWord && !profile.words.has(word)) {
    return {
      word,
      knownWord: true,
      score: 1.05 + Math.min(0.28, word.length * 0.03),
    }
  }
  const rank = profile.ranks.get(word)
  if (rank !== undefined) {
    return {
      word,
      knownWord: true,
      score: 1.22 + rank * 0.42 + Math.min(0.34, word.length * 0.045),
    }
  }

  // Plausible inflections and German compounds help decoding, but only an
  // exact dictionary word is considered strong enough for self-training.
  const inflectionSuffixes = language === 'de'
    ? ['e', 'en', 'er', 'es', 'em', 'n', 's', 'st', 't']
    : ['s', 'es', 'ed', 'er', 'ing', 'ly']
  const hasKnownStem = word.length >= 5 && inflectionSuffixes.some((suffix) => {
    if (!word.endsWith(suffix) || word.length - suffix.length < 3) return false
    return profile.words.has(word.slice(0, -suffix.length))
  })
  if (hasKnownStem) return { word, knownWord: false, score: 0.54 }

  if (language === 'de' && word.length >= 7) {
    for (let split = 3; split <= word.length - 3; split += 1) {
      if (profile.words.has(word.slice(0, split)) && profile.words.has(word.slice(split))) {
        return { word, knownWord: false, score: 0.62 }
      }
    }
  }
  return { word, knownWord: false, score: 0 }
}
