import type { AutomaticRecognitionResult, RecognitionLanguage } from './recognition'

export type NeuralTextModeEvidence = {
  confidence: number
  wordCount?: number
  knownWordRatio?: number
}

export type PersonalizedTextModeEvidence = {
  confidence: number
  source?: 'personalized' | 'neural' | 'classical' | 'hybrid'
  personalizedCharacters?: number
}

export type NeuralTextModeAssessment = {
  shouldUseText: boolean
  letters: number
  digits: number
  visibleCharacters: number
  words: number
  letterRatio: number
  wordLike: boolean
  explicitFormulaSyntax: boolean
  reason: 'personalized' | 'known-word' | 'sentence' | 'letter-sequence' | 'insufficient' | 'formula'
}

export const hasDecisiveMathLayout = (mathValue: string) => (
  /\\(?:frac|sqrt|begin|matrix|cases)\b|[_^]\{|[=≤≥≠≈]/u.test(mathValue)
  || /\\(?:int|iint|iiint|oint|sum|prod|lim)\b[^\n]*[_^]\{/u.test(mathValue)
  || /(?:[\p{L}\d}\)])\s*(?:[+×÷]|\\(?:times|div|cdot|pm)\b)\s*(?:[\p{L}\d\\({])/u.test(mathValue)
)

/**
 * The generic LaTeX check deliberately treats scripts as mathematics.  The
 * automatic recognizer, however, can provide stronger contradictory evidence:
 * a complete word-like letter sequence. Complete dictionary words and clearly
 * title-cased names can survive a naturally uneven baseline; unknown lowercase
 * terms still need strict alignment. This prevents a rejected
 * `T_{e s t}`-style hypothesis from becoming decisive again in the
 * neural/personalized arbitration layer without weakening real scripts.
 */
export const isScriptOnlyBaselineTextConflict = (automatic: AutomaticRecognitionResult | null) => {
  if (!automatic?.evidence || !/[_^]\{/u.test(automatic.mathValue)) return false
  const { text, math } = automatic.evidence
  const compactText = automatic.textValue.normalize('NFC').replace(/\s+/gu, '')
  const completeKnownWords = (
    text.words >= 1 &&
    text.knownWords === text.words &&
    text.letters >= 3
  )
  const completePlausibleWords = (
    text.words >= 1 &&
    (text.plausibleWords ?? text.knownWords) === text.words &&
    text.letters >= 4
  )
  const properNameShape = (
    text.words === 1 &&
    text.letters >= 4 &&
    /^[A-ZÄÖÜ][a-zäöü]+$/u.test(compactText)
  )
  const weakTwoLetterWord = (
    text.words === 1 &&
    text.letters === 2 &&
    text.knownWords === 1 &&
    (math.weakScriptAssignments ?? 0) >= 1 &&
    !math.decisiveStructure
  )
  return (
    math.layoutAssignments >= 1 &&
    math.fractions === 0 &&
    math.relations === 0 &&
    math.operators === 0 &&
    math.largeOperators === 0 &&
    text.letterRatio >= 0.86 &&
    text.words >= 1 &&
    (
      // In a pure all-letter hypothesis, a complete dictionary word is
      // stronger evidence than the relative height of its glyphs.  Capitals,
      // ascenders and naturally drifting baselines can otherwise turn e.g.
      // `Hallo` into `H_{allo}`.  A title-cased unknown word receives the same
      // protection so names are not punished merely for missing from the
      // compact offline dictionary. Digits/operators/relations are excluded
      // above and therefore keep real x_1-style formulae decisive.
      completeKnownWords ||
      completePlausibleWords ||
      weakTwoLetterWord ||
      properNameShape ||
      text.strongSentence ||
      (
        text.visibleCharacters >= 3 &&
        text.letters >= 3 &&
        text.knownWords === text.words &&
        text.baselineAlignment >= 0.72
      ) ||
      (
        text.visibleCharacters >= 4 &&
        text.letters >= 4 &&
        text.baselineAlignment >= 0.72
      ) ||
      (
        text.visibleCharacters >= 3 &&
        text.letters >= 3 &&
        text.baselineAlignment >= 0.9
      )
    )
  )
}

export const hasDecisiveAutomaticMathLayout = (automatic: AutomaticRecognitionResult | null) => Boolean(
  automatic &&
  !isScriptOnlyBaselineTextConflict(automatic) &&
  (automatic.evidence?.math.decisiveStructure === true || hasDecisiveMathLayout(automatic.mathValue)),
)

export const hasStrongNeuralWordEvidence = (
  neural: NeuralTextModeEvidence,
  letters: number,
  wordLike: boolean,
) => (
  neural.confidence >= 50
  && (neural.wordCount ?? 0) >= 1
  && (neural.knownWordRatio ?? 0) >= 0.7
  && letters >= 3
  && wordLike
)

export const hasStrongNeuralSentenceEvidence = (
  neural: NeuralTextModeEvidence,
  letters: number,
  wordLike: boolean,
) => (
  neural.confidence >= 76
  && (neural.wordCount ?? 0) >= 2
  && (neural.knownWordRatio ?? 0) >= 0.45
  && letters >= 6
  && wordLike
)

/**
 * A personal glyph decision is independent evidence, not another spelling
 * guess from the line model. In particular, a line model that initially calls
 * a trained `T` an integral must not be allowed to veto the corrected result
 * merely by reporting zero known words. Requiring every short result (and at
 * least half of a longer result) to be backed by personal glyphs keeps actual
 * formulas out of text mode while making explicit user training visible.
 */
export const hasStrongPersonalizedTextEvidence = (
  evidence: PersonalizedTextModeEvidence,
  letters: number,
  visibleCharacters: number,
  explicitMath: boolean,
) => {
  const personalizedCharacters = Math.max(0, evidence.personalizedCharacters ?? 0)
  const requiredCharacters = letters <= 2 ? letters : Math.ceil(letters * 0.5)
  return (
    !explicitMath
    && letters >= 1
    && letters === visibleCharacters
    && evidence.confidence >= 24
    && (evidence.source === 'personalized' || evidence.source === 'hybrid')
    && personalizedCharacters >= requiredCharacters
  )
}

/**
 * A normal sentence used to be trapped in math mode when isolated tall
 * letters were geometrically mistaken for integrals. Complete line evidence
 * may correct that decision, but actual equations, fractions and radicals
 * remain protected.
 */
export const neuralTextMayOverrideAutomaticMode = (
  neural: NeuralTextModeEvidence,
  automatic: AutomaticRecognitionResult | null,
  letters: number,
  wordLike: boolean,
) => {
  if (!automatic) return true
  if (hasDecisiveAutomaticMathLayout(automatic)) {
    return false
  }
  return (
    automatic.mathScore - automatic.textScore < 2.2 ||
    hasStrongNeuralSentenceEvidence(neural, letters, wordLike) ||
    hasStrongNeuralWordEvidence(neural, letters, wordLike)
  )
}

const explicitFormulaSyntax = (value: string) => (
  /[=+×÷√∫∑Σ∏Π∞^_≤≥≠≈]/u.test(value)
  || /\d\s*[*/]\s*(?:\p{L}|\d)/u.test(value)
  || /(?:^|\s)\p{L}\s*[*/]\s*\p{L}(?:\s|$)/u.test(value)
)

/** Names of functions as they stand in formulas, also in French and Italian schoolbooks (tg, sen). */
const FUNCTION_NAME = '(?<![\\p{L}\\p{M}])(?:(?:arc|ar)?(?:sin|cos|tan|cot|tg|cotg|ctg|sen)h?|log|ln|lg|sec|csc|lim|exp|max|min|mod|det|ggt|kgv)(?![\\p{L}\\p{M}])'
const FUNCTION_NAMES = new RegExp(FUNCTION_NAME, 'giu')
/** Behind a function: a bracket, a sign or another function; then an argument (`x`, `ab`, `2a`) that no word follows. */
const FUNCTION_ARGUMENT = new RegExp(`^(?:[([{|=+\\-×÷/*√^_²³]|${FUNCTION_NAME}|\\d*\\p{L}{1,2}(?![\\p{L}\\p{M}])(?![^\\S\\n]*(?!${FUNCTION_NAME})\\p{L}{3}))`, 'iu')
const SHORT_WORD = /^(?:am|an|du|es|et|il|im|in|is|it|la|le|on|to|un)(?![\p{L}\p{M}])/iu

/**
 * The function names in a reading that belong to a formula. Many of them are words too: "max. 20 Personen", "log in" and
 * "Der Sinus sin ist" are writing.
 */
const formulaFunctions = (text: string) => [...text.matchAll(FUNCTION_NAMES)].map((match) => {
  const rest = text.slice(match.index + match[0].length)
  const after = rest.replace(/^[^\S\n]+/u, '')
  // "Max M. und Lea S.", "Max (Klasse 3b)": a name, unless a sign of a formula follows
  if (/^M(?:ax|in)$/u.test(match[0]) && !/^(?:\(|\s*[=+×÷^_√])/u.test(rest)) return ''
  // `sin 30`, but "max 20 Personen"
  const number = /^\d/u.test(after) && !/^(?:max|min|sec|exp|mod|det)$/iu.test(match[0])
  return number || (FUNCTION_ARGUMENT.test(after) && !SHORT_WORD.test(after)) ? match[0] : ''
}).filter(Boolean)

/**
 * Whether the line model's reading is clearly writing and not a formula. The glyph recognizer finds an `=` or `\sum` in
 * almost every page of joined-up letters, so its formula may not veto such a reading (and need not run for it at all).
 * Without a dictionary no word is known: the answer is then no, and the glyph recognizer decides as before.
 */
export const readsAsProse = (text: string, neural: NeuralTextModeEvidence) => {
  const functions = formulaFunctions(text.normalize('NFC'))
  const visible = Array.from(text.normalize('NFC')).filter((character) => !/\s/u.test(character))
  const letters = visible.filter((character) => /^\p{L}$/u.test(character)).length - functions.join('').length
  // The names of functions are in the dictionaries, but `sin(a)` is no word of a sentence.
  const words = Math.max(0, (neural.wordCount ?? 0) - functions.length)
  const known = Math.max(0, (neural.wordCount ?? 0) * (neural.knownWordRatio ?? 0) - functions.length) / Math.max(1, words)
  if (neural.confidence < 60 || words < 3) return false
  // With operators in it only a page of mostly sentences counts (a solution with its explanation).
  if (explicitFormulaSyntax(text)) return words >= 8 && known >= 0.7 && letters >= 30
  if (letters < visible.length * 0.8) return false
  // The dictionaries are German and English; a longer text in another language still has a few words in common with them.
  if (words >= 8) return known >= 0.3
  // A short note, without a function in it. Products of variables (`ab ac`) read as short words, some of them known.
  return !functions.length && (known >= 0.9 || (known >= 0.6 && letters >= words * 3.5))
}

/**
 * One shared arbitration gate is used by FaNotes and embedded GlyphenWerk.
 * It evaluates the complete line result instead of treating every tall glyph
 * as an independent mode vote.  Strong prose may overrule isolated false
 * integral hypotheses; formulas with relations, radicals, fractions, scripts,
 * limits, or balanced operators remain protected by the automatic evidence.
 */
export const assessNeuralTextModeCandidate = (
  text: string,
  language: RecognitionLanguage,
  neural: NeuralTextModeEvidence,
  automatic: AutomaticRecognitionResult | null,
  personalized?: PersonalizedTextModeEvidence,
): NeuralTextModeAssessment => {
  const normalized = text.normalize('NFC').trim()
  const visible = Array.from(normalized).filter((character) => !/\s/u.test(character))
  const letters = visible.filter((character) => /^\p{L}$/u.test(character)).length
  const digits = visible.filter((character) => /^\d$/u.test(character)).length
  const words = normalized.match(language === 'de' ? /[A-Za-zÄÖÜäöü]{2,}/gu : /[A-Za-z]{2,}/gu) ?? []
  const letterRatio = letters / Math.max(1, visible.length)
  const wordLike = letters >= Math.max(2, Math.ceil(visible.length * 0.55))
  const formulaSyntax = explicitFormulaSyntax(normalized)
  const strongPersonalized = personalized
    ? hasStrongPersonalizedTextEvidence(personalized, letters, visible.length, formulaSyntax)
    : false
  const strongKnownWord = hasStrongNeuralWordEvidence(neural, letters, wordLike)
  const strongSentence = hasStrongNeuralSentenceEvidence(neural, letters, wordLike) || (
    neural.confidence >= 38 &&
    words.length >= 2 &&
    letters >= 6 &&
    letterRatio >= 0.68
  )
  const strongLetterSequence = (
    neural.confidence >= 64 &&
    letters >= 4 &&
    letterRatio >= 0.8 &&
    words.length >= 1
  )
  const proseDominatesCandidateFormula = (
    formulaSyntax &&
    strongSentence &&
    words.length >= 3 &&
    letters >= 9 &&
    letters >= digits * 2 &&
    !/[√∫∑Σ∏Π∞^_≤≥≠≈]/u.test(normalized)
  )
  const safeCandidate = !formulaSyntax || proseDominatesCandidateFormula
  const alignedUnknownLetters = (
    letters >= 3 &&
    letterRatio >= 0.86 &&
    neural.confidence >= 64 &&
    words.length >= 1 &&
    isScriptOnlyBaselineTextConflict(automatic ?? null)
  )
  const knownTwoLetterWord = (
    letters === 2 &&
    words.length === 1 &&
    letterRatio >= 0.86 &&
    neural.confidence >= 50 &&
    (neural.wordCount ?? 0) >= 1 &&
    (neural.knownWordRatio ?? 0) >= 1 &&
    isScriptOnlyBaselineTextConflict(automatic ?? null)
  )
  const enoughTextEvidence = strongPersonalized || strongKnownWord || strongSentence || strongLetterSequence || knownTwoLetterWord || alignedUnknownLetters
  const candidateProperName = (
    neural.confidence >= 70 &&
    words.length === 1 &&
    letters >= 4 &&
    /^[A-ZÄÖÜ][a-zäöü]+$/u.test(normalized)
  )
  const scriptOnlyWordConflict = Boolean(
    automatic?.evidence &&
    /[_^]\{/u.test(automatic.mathValue) &&
    automatic.evidence.math.layoutAssignments >= 1 &&
    automatic.evidence.math.fractions === 0 &&
    automatic.evidence.math.relations === 0 &&
    automatic.evidence.math.operators === 0 &&
    automatic.evidence.math.largeOperators === 0 &&
    automatic.evidence.math.strongSymbols === 0 &&
    automatic.evidence.math.digits === 0 &&
    letters >= 3 &&
    letterRatio >= 0.86 &&
    !formulaSyntax &&
    (strongKnownWord || strongSentence || candidateProperName)
  )
  const collapsedWideWordIntegral = Boolean(
    automatic?.evidence &&
    /^\\int$/u.test(automatic.mathValue.trim()) &&
    automatic.evidence.math.largeOperators >= 1 &&
    automatic.evidence.math.visibleCharacters <= 1 &&
    automatic.evidence.math.digits === 0 &&
    automatic.evidence.math.fractions === 0 &&
    automatic.evidence.math.relations === 0 &&
    automatic.evidence.math.layoutAssignments === 0 &&
    (automatic.evidence.text.inkAspectRatio ?? 0) >= 1.2 &&
    letters >= 3 &&
    (neural.wordCount ?? 0) >= 1 &&
    (neural.knownWordRatio ?? 0) >= 1
  )
  const decisiveAutomaticMath = Boolean(
    automatic && !collapsedWideWordIntegral && (() => {
      const math = automatic.evidence?.math
      // A bare integral-like glyph has no mathematical context of its own.
      // When the independent text beam sees the same letter, or a complete
      // multi-letter personal sequence contradicts the collapsed operator,
      // explicit GlyphenWerk evidence wins. Limits, relations, fractions,
      // scripts, operands and real formulas remain decisive.
      const bareLargeOperatorConflict = Boolean(
        strongPersonalized
        && math
        && math.visibleCharacters <= 2
        && math.largeOperators >= 1
        && math.digits === 0
        && math.operators === 0
        && math.relations === 0
        && math.fractions === 0
        && math.layoutAssignments === 0
        && !/[_^]\{/u.test(automatic.mathValue)
        && (
          letters >= 2
          || automatic.textValue.normalize('NFC').replace(/\s+/gu, '') === normalized.replace(/\s+/gu, '')
        )
      )
      return !bareLargeOperatorConflict && !scriptOnlyWordConflict && hasDecisiveAutomaticMathLayout(automatic)
    })(),
  )
  const mayOverride = neuralTextMayOverrideAutomaticMode(neural, automatic, letters, wordLike)
  const shouldUseText = readsAsProse(normalized, neural) || safeCandidate && enoughTextEvidence && !decisiveAutomaticMath && (
    automatic?.mode === 'text' || mayOverride || strongPersonalized || collapsedWideWordIntegral
  )
  const reason: NeuralTextModeAssessment['reason'] = !safeCandidate
    ? 'formula'
    : strongPersonalized
      ? 'personalized'
      : strongSentence
        ? 'sentence'
        : strongKnownWord
          ? 'known-word'
          : strongLetterSequence
            ? 'letter-sequence'
            : 'insufficient'
  return {
    shouldUseText,
    letters,
    digits,
    visibleCharacters: visible.length,
    words: words.length,
    letterRatio,
    wordLike,
    explicitFormulaSyntax: formulaSyntax,
    reason,
  }
}
