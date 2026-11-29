import type { TextLanguage } from '../types'
import type { SpellingSuggestion } from './spellingSuggest'

/**
 * Rules around the spelling engine that make its answers better without touching the dictionaries
 * or the Rust core: German umlaut digraphs (ae/oe/ue), phonetic ranking, a stricter autocorrect
 * decision, lowercase German nouns after an article, and the personal dictionary file format.
 * Everything here is pure and synchronous, so the same rules run for the worker and the
 * TypeScript engine.
 */

/* ---------- keys and folding ---------- */

export const foldLetters = (word: string) => (
  word.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('de-CH').replaceAll('ß', 'ss')
)

/** The Cologne phonetics code of a German word: words that sound alike share a code ("Fisik" and "Physik"). */
export const colognePhonetics = (word: string): string => {
  const letters = [...word.normalize('NFC').toLocaleLowerCase('de-CH').replaceAll('ß', 'ss').replaceAll('ä', 'a').replaceAll('ö', 'o').replaceAll('ü', 'u')].filter((letter) => /[a-z]/u.test(letter))
  let code = ''
  letters.forEach((letter, index) => {
    const before = letters[index - 1] ?? ''
    const after = letters[index + 1] ?? ''
    let digit = ''
    switch (letter) {
      case 'a': case 'e': case 'i': case 'j': case 'o': case 'u': case 'y': digit = '0'; break
      case 'h': digit = ''; break
      case 'b': digit = '1'; break
      case 'p': digit = after === 'h' ? '3' : '1'; break
      case 'd': case 't': digit = 'csz'.includes(after) && after ? '8' : '2'; break
      case 'f': case 'v': case 'w': digit = '3'; break
      case 'g': case 'k': case 'q': digit = '4'; break
      case 'c':
        if (index === 0) digit = 'ahkloqrux'.includes(after) && after ? '4' : '8'
        else digit = 'ahkoqux'.includes(after) && after && !'sz'.includes(before) ? '4' : '8'
        break
      case 'x': digit = 'ckq'.includes(before) && before ? '8' : '48'; break
      case 'l': digit = '5'; break
      case 'm': case 'n': digit = '6'; break
      case 'r': digit = '7'; break
      case 's': case 'z': digit = '8'; break
      default: digit = ''
    }
    code += digit
  })
  return code.replace(/(.)\1+/gu, '$1').replace(/(?<=.)0/gu, '')
}

/** A rough sound key for English and French: enough to tell "fotosynthesis" from "photosynthesis". */
const roughPhonetics = (word: string): string => (
  foldLetters(word)
    .replace(/ph/gu, 'f').replace(/ck|ch(?=[^e])|q/gu, 'k').replace(/c(?=[aou])/gu, 'k').replace(/c/gu, 's')
    .replace(/[aeiouy]+/gu, (match, offset: number) => (offset === 0 ? 'a' : ''))
    .replace(/(.)\1+/gu, '$1').replace(/[sxtz]$/u, '').replace(/h/gu, '')
)

export const phoneticKey = (word: string, language: TextLanguage) => (
  language === 'de' ? colognePhonetics(word) : roughPhonetics(word)
)

/* ---------- umlaut digraphs ---------- */

const DIGRAPHS: Array<[string, string]> = [['ae', 'ä'], ['oe', 'ö'], ['ue', 'ü']]

/** Every spelling of `word` with some of its ae/oe/ue written as umlauts, except the word itself ("Woerterbuch" → "Wörterbuch"). */
export const umlautVariants = (word: string): string[] => {
  const lower = word.normalize('NFC').toLocaleLowerCase('de-CH')
  const spots: Array<{ at: number; umlaut: string }> = []
  for (let at = 0; at < lower.length - 1; at += 1) {
    const pair = lower.slice(at, at + 2)
    const found = DIGRAPHS.find(([digraph]) => digraph === pair)
    // "eue", "aue", "oue": the u or e belongs to a diphthong and not to a digraph.
    if (found && !(found[0] === 'ue' && 'aeo'.includes(lower[at - 1] ?? '-')) && !(pair === 'ae' && lower[at + 2] === 'u')) spots.push({ at, umlaut: found[1] })
  }
  if (!spots.length || spots.length > 4) return []
  const variants: string[] = []
  for (let mask = 1; mask < 1 << spots.length; mask += 1) {
    let result = ''
    let cursor = 0
    spots.forEach((spot, index) => {
      if (!(mask & (1 << index)) || spot.at < cursor) return
      result += lower.slice(cursor, spot.at) + spot.umlaut
      cursor = spot.at + 2
    })
    variants.push(result + lower.slice(cursor))
  }
  return [...new Set(variants)].filter((variant) => variant !== lower)
}

/** Function words whose umlaut form is so common that a typed "fuer" is surely "für". */
const SAFE_UMLAUT_WORDS = new Set('für über während können müssen möchte möchten könnte könnten müsste würde würden wäre wären hätte hätten später schön natürlich zurück prüfung gewählt früher früh grösser grösste größer grössere'.split(' '))

/* ---------- German capitalisation ---------- */

/** Words after which a German noun follows. Only forms that are no pronoun, verb or adverb elsewhere. */
const DETERMINERS = new Set((
  'der die das den dem des ein eine einen einem einer eines kein keine keinen keinem keiner mein meine meinen meinem meiner '
  + 'dein deine deinen deinem deiner seine seinen seinem seiner ihre ihren ihrem ihrer unser unsere unseren unserem unserer '
  + 'dieser diese dieses diesen diesem jeder jede jedes jeden jedem zum zur im am vom beim ins ans aufs'
).split(' '))

/** Common school nouns that are never a valid word in lowercase (no verb, adjective or adverb of the same spelling). */
const NOUNS = new Set((
  'haus häuser schule schulen schüler schülerin schülerinnen lehrer lehrerin lehrerinnen klasse klassen buch bücher heft hefte seite seiten aufgabe aufgaben hausaufgabe hausaufgaben '
  + 'prüfung prüfungen test tests note noten zeugnis frage antwort beispiel beispiele problem probleme lösung lösungen ergebnis ergebnisse thema themen text texte satz sätze wort wörter '
  + 'stadt städte land länder dorf dörfer strasse strassen wege platz plätze brücke berg berge fluss flüsse see seen meer meere wald wälder garten gärten '
  + 'mensch menschen kind kinder mann männer frau frauen mädchen freund freunde freundin eltern vater mutter bruder schwester familie familien person personen '
  + 'wasser luft erde feuer sonne mond energie kraft kräfte stoff stoffe körper wärme temperatur druck gewicht masse '
  + 'jahr jahre woche wochen monat monate stunde stunden minute minuten sekunde sekunden zeit zeiten geschichte geschichten '
  + 'arbeit gesellschaft regierung gesetz gesetze staat staaten volk völker kampf krieg kriege frieden partei parteien wahl wahlen '
  + 'zahl werte funktion funktionen gleichung gleichungen formel formeln punkt punkte linie linien kreis kreise winkel dreieck dreiecke fläche flächen '
  + 'zelle zellen pflanze tier tiere organismus organismen gen gene knochen muskel muskeln herz blut gehirn '
  + 'versuch versuche experiment experimente messung messungen modell modelle theorie theorien methode methoden unterschied unterschiede ursache ursachen folge wirkung wirkungen '
  + 'computer programm programme daten datei dateien bild bilder film filme musik lied lieder sprache sprachen'
).split(' '))

/** `Haus` for a lowercase "haus" right after an article ("das haus"); null when the rule does not apply. */
export const capitalisationFix = (previousWord: string, word: string): string | null => {
  if (!word || word[0] !== word[0].toLocaleLowerCase('de-CH') || word !== word.toLocaleLowerCase('de-CH')) return null
  const lower = word.normalize('NFC').toLocaleLowerCase('de-CH')
  if (!NOUNS.has(lower) || !DETERMINERS.has(previousWord.normalize('NFC').toLocaleLowerCase('de-CH'))) return null
  return lower.charAt(0).toLocaleUpperCase('de-CH') + lower.slice(1)
}

/** The word before `offset` in `line` when only blanks separate them. */
export const previousWordOf = (line: string, offset: number): string | null => /(\p{L}+)[ \t]+$/u.exec(line.slice(0, offset))?.[1] ?? null

/* ---------- suggestions ---------- */

export type RefineOptions = {
  /** True when the word is a valid word of the language (exact list, Bloom or personal dictionary). */
  isWord: (word: string, language: TextLanguage) => boolean
  /** Offer the umlaut reading of a typed ae/oe/ue first (default). The autocorrect decision leaves it out. */
  digraphs?: boolean
}

const PHONETIC_BONUS = 18
const FIRST_LETTER_PENALTY = 20
const DIGRAPH_SCORE = 60

/**
 * Re-orders the engine's suggestions: a typed digraph that makes a real word ("Woerterbuch") goes first,
 * candidates that sound like the typed word move up, and a candidate with another first letter
 * moves down, since the first letter is rarely the one that slipped.
 */
export const refineSuggestions = (
  typed: string,
  languages: readonly TextLanguage[],
  suggestions: SpellingSuggestion[],
  { isWord, digraphs = true }: RefineOptions,
  limit: number,
): SpellingSuggestion[] => {
  const typedFold = foldLetters(typed)
  const typedFirst = typedFold[0]
  const restoreCase = (candidate: string, language: TextLanguage) => {
    const letters = [...typed].filter((character) => /\p{L}/u.test(character))
    const upper = letters.length > 1 && letters.every((character) => character === character.toLocaleUpperCase() && character !== character.toLocaleLowerCase())
    if (upper) return candidate.toLocaleUpperCase(language === 'de' ? 'de-CH' : language)
    return letters[0] && letters[0] !== letters[0].toLocaleLowerCase() ? candidate.charAt(0).toLocaleUpperCase() + candidate.slice(1) : candidate
  }
  const seen = new Set<string>()
  const ranked: SpellingSuggestion[] = []
  if (digraphs && languages.includes('de') && /\p{L}/u.test(typed)) {
    for (const variant of umlautVariants(typed)) {
      if (!isWord(variant, 'de')) continue
      const word = restoreCase(variant, 'de')
      seen.add(word)
      ranked.push({ word, distance: 1, score: DIGRAPH_SCORE, language: 'de' })
    }
  }
  const typedKeys = new Map<TextLanguage, string>()
  for (const suggestion of suggestions) {
    if (seen.has(suggestion.word)) continue
    seen.add(suggestion.word)
    if (suggestion.word.includes(' ')) {
      ranked.push(suggestion)
      continue
    }
    const key = typedKeys.get(suggestion.language) ?? phoneticKey(typed, suggestion.language)
    typedKeys.set(suggestion.language, key)
    const candidateFold = foldLetters(suggestion.word)
    let score = suggestion.score
    const soundsAlike = Boolean(key) && phoneticKey(suggestion.word, suggestion.language) === key
    if (soundsAlike) score -= PHONETIC_BONUS
    // "Fisik" → "Physik": a letter that sounds the same may open the word differently.
    else if (candidateFold[0] !== typedFirst) score += FIRST_LETTER_PENALTY
    ranked.push({ ...suggestion, score, rawScore: suggestion.score })
  }
  return ranked.sort((left, right) => left.score - right.score || left.word.localeCompare(right.word, 'de')).slice(0, limit)
}

/* ---------- autocorrect ---------- */

export type AutocorrectInput = {
  typed: string
  language: TextLanguage | null
  sentenceStart: boolean
  /** Candidates after `refineSuggestions` (without the digraph reading), best first. */
  candidates: SpellingSuggestion[]
}

/** The best candidate must beat the second one by this much (the engine's own rule asks for 20, on unranked scores). */
const MINIMUM_RUNNER_UP_GAP = 25
const MINIMUM_RAW_GAP = 20
/** A replacement or insertion plus a long reach is too uncertain to apply unasked. */
const MAXIMUM_SCORE = 130

/**
 * The one replacement safe enough to apply while typing, or null. The caller already knows the word is
 * unknown to every dictionary and no name. A fix keeps the typed first letter (a slip rarely hits
 * it), is one edit away, and clearly beats the second candidate; a capitalised word outside a
 * sentence start is a name in English and French notes.
 */
export const decideRefinedAutocorrect = ({ typed, language, sentenceStart, candidates }: AutocorrectInput): SpellingSuggestion | null => {
  if (typed.length < 3 || typed.length > 24 || !/^\p{L}+$/u.test(typed)) return null
  const letters = [...typed]
  const upper = letters.filter((letter) => letter !== letter.toLocaleLowerCase() && letter === letter.toLocaleUpperCase())
  // Acronyms and camelCase are deliberate spellings.
  if (upper.length > 1 || (upper.length === 1 && letters[0] !== upper[0])) return null
  if (upper.length === 1 && (language === 'en' || language === 'fr') && !sentenceStart) return null
  const nearest = candidates.filter((candidate) => candidate.distance === 1 && !candidate.word.includes(' '))
  const [best, runnerUp] = nearest
  if (!best || best.score >= MAXIMUM_SCORE) return null
  if (foldLetters(best.word)[0] !== foldLetters(typed)[0]) return null
  if (runnerUp && runnerUp.score - best.score < MINIMUM_RUNNER_UP_GAP) return null
  // The sound bonus may order candidates, but it never decides alone: the plain scores must keep their own margin.
  if (runnerUp && (runnerUp.rawScore ?? runnerUp.score) - (best.rawScore ?? best.score) < MINIMUM_RAW_GAP) return null
  return best
}

/** "fuer" → "für": the umlaut form of a typed digraph, for lowercase words (or a sentence opener) with exactly one real-word reading. */
export const digraphAutocorrect = (
  typed: string,
  context: { language: TextLanguage | null; sentenceStart: boolean },
  isWord: (word: string) => boolean,
): SpellingSuggestion | null => {
  if (context.language !== 'de' || typed.length < 3 || typed.length > 24 || !/^\p{L}+$/u.test(typed)) return null
  const capitalised = typed[0] !== typed[0].toLocaleLowerCase()
  if (typed !== typed.toLocaleLowerCase() && !(capitalised && typed.slice(1) === typed.slice(1).toLocaleLowerCase())) return null
  const real = umlautVariants(typed).filter((variant) => isWord(variant))
  if (real.length !== 1) return null
  const [variant] = real
  if (capitalised && !(context.sentenceStart && SAFE_UMLAUT_WORDS.has(variant))) return null
  const word = capitalised ? variant.charAt(0).toLocaleUpperCase('de-CH') + variant.slice(1) : variant
  return { word, distance: 1, score: DIGRAPH_SCORE, language: 'de' }
}

/* ---------- personal dictionary file ---------- */

export const PERSONAL_DICTIONARY_FILE_FORMAT = 'fanotes-personal-dictionary-v1'

/** The personal dictionary as a small JSON file (also readable by the Android app): sorted, lowercase words. */
export const serializePersonalDictionary = (words: Iterable<string>): string => (
  `${JSON.stringify({ format: PERSONAL_DICTIONARY_FILE_FORMAT, words: [...new Set(words)].sort((left, right) => left.localeCompare(right, 'de')) }, null, 2)}\n`
)

/** The words of a personal dictionary file; throws on a file of another format, drops anything that is no word. */
export const parsePersonalDictionary = (text: string): string[] => {
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || (parsed as { format?: unknown }).format !== PERSONAL_DICTIONARY_FILE_FORMAT) throw new Error('Not a FaNotes personal dictionary.')
  const words = (parsed as { words?: unknown }).words
  if (!Array.isArray(words)) throw new Error('The personal dictionary has no word list.')
  return [...new Set(words.filter((word): word is string => typeof word === 'string').map((word) => word.trim()).filter((word) => word.length >= 2 && word.length <= 64 && /^\p{L}[\p{L}\p{M}'’-]*$/u.test(word)))]
}
