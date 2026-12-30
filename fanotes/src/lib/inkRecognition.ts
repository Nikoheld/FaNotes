/**
 * FaNotes ink recognizer: pen strokes → text lines. Desktop only.
 *
 * The renderer groups strokes into lines and renders each into the `fanotes-ink-line-v1` model
 * image with `fanotes-recog` (WASM). The CTC line model runs natively in the `fanotes-ocr`
 * sidecar through `window.fanotes.recognizeInkLine`; the same WASM module then decodes the
 * output with a character language model, the spelling dictionary and the writer's personal
 * vocabulary. Nothing runs in the browser, so the web and Android clients, which have no
 * sidecar, do not do this recognition.
 *
 * Model weights stay native (verified by the sidecar against the manifest digest). The renderer
 * only fetches the small language-model files, verified here, on the first conversion.
 */
import type { Stroke } from '../../../src/types'
import {
  inkCtcLoss,
  inkDecode,
  inkGroupLines,
  inkLineImage,
  inkSpanBoxes,
  setInkLanguageModel,
  addInkExactWords,
  setInkLexicon,
  setInkPersonalWords,
} from './recogWasm/fanotes_recog_wasm.js'
import { ensureRecogWasm, loadRecogWasm } from './recogCore'
import { createRecognitionGate, RecognitionCancelled, type RecognitionGate } from './recognitionGate'
import { recognitionBands } from './recognitionBands'
import { byRows, crossedOutWords, enclosing, figureStrokes, isWordList, repairInkLines, farTallerStrokes, typicalLineHeight, type InkBox, type PenTime } from './inkLineRepair'
import { drawnShapes, pageColumns, shapeLineHeight, writtenApart, type DrawnShape, type InkPath } from './inkPageLayout'
import { settleListNumbers } from './inkListNumbers'
import { digitHeight, formulaParts, inkSigns, isPieced, partStrokes, raisedGroups } from './inkFormulaLayout'
import { answerFault, inkEvidence } from './inkFormulaEvidence'
import { formulaChars, formulaPicture, joinedParts, likeInk, notForModel, rowParts, type FormulaChar } from './inkFormulaModel'
import { biasedLogits, formulaBias, readFormula, settleSigns, withInkSigns, type PlacedChar } from './inkFormulaRead'
import { lowestConfidence, wordsWithConfidence, wordWith } from './inkLetterEvidence'
import { withWordGapSpaces } from './inkWordGaps'
import { FORMULA_DECODER, inkFormulaReading, raisedExponentIndexes, restoredNumbers } from './inkFormula'
import { personalCandidates, replaceCharacterSpan } from './inkPersonalSnap'
import { effectiveOcrThreadCount } from './resourceLimits'
import {
  INK_RETRY_VARIANTS,
  INK_SHEAR_RETRY,
  LARGER_SCALE,
  MERGE_SCORE_MARGIN,
  BRACKET_COMMA_MARGIN,
  BRACKET_STRETCH,
  FIRST_LETTER_MARGIN,
  NARROW_LINE_MARGIN,
  NARROW_SCALE,
  NARROW_STRETCH,
  NARROW_STRETCH_MARGIN,
  NARROW_WORD_MARGIN,
  SHEAR_LINE_MARGIN,
  SHEAR_SCORE_MARGIN,
  SPLICE_SCORE_MARGIN,
  WIDTH_RETRY_MARGIN,
  MIXED_CASE_SCALE,
  capitalizesOnlyTheFirstLetter,
  aToAeIndexes,
  charactersSeparatingFinalB,
  dToBIndexes,
  separateFinalBIndexes,
  fToLowerIndexes,
  finalLetterApostropheIndexes,
  rToNIndexes,
  replacesBracketPeriodWithComma,
  rewriteWord,
  charactersWithWordEdits,
  sameLettersAllowingCapsJoin,
  foldInkWord,
  hasLongUnknownWord,
  hasMixedInteriorCase,
  longUnknownWordEdits,
  narrowScaleKeepsKnownWords,
  capitalizedNounAfterDeterminer,
  capitalizedSentenceAdverb,
  capitalizeLoneLowercase,
  lowercaseVerbSein,
  interiorCapitalNeighbor,
  umlautAndOneOtherLetter,
  nounAfterAttributiveAdjective,
  capitalCompoundIndex,
  kraftPluralFromReading,
  largerScaleGrowsOneWord,
  tripleLetterFromNarrowGreedy,
  hasOneOddLetterGroup,
  longerKnownCropWord,
  quotedWordAfterDoubleSix,
  leadingStrokesAreTicks,
  COMPOUND_PEN,
  COMPOUND_SHEAR,
  COMPOUND_SCALE,
  dictionaryCompound,
  isolatedWideGroups,
  capitalizeEnglishPronoun,
  periodBeforeCapitals,
  quoteAfterParenthesis,
  closeBracketAfterLetter,
  openingBracketFromTrace,
  oneLetterFromCloseReading,
  laterDictionaryCaseFromBeam,
  lowercaseMidSentenceAdverb,
  unknownWordFromReading,
  repeatedLetterGroup,
  nearTripleLetterGroup,
  loneLetterBesideTriples,
  capitalizeWordAfterInitial,
  shorterTraceBeforePeriod,
  trailingTraceDeletion,
  restoreMitFromTopReading,
  restoreAllCapsTraceWord,
  joinReadingWithoutSpace,
  traceAgreedUnknownWord,
  unlistedWordFromReading,
  knownEndingFromReading,
  tracedShorterKnownWord,
  tracedUnlistedWord,
  knownSuffixFromReading,
  joinedReadingFromClose,
  knownVowelFromReading,
  camelSplitFromReading,
  shortKnownWordFromReading,
  functionWordBeforeStem,
  knownConsonantFromReading,
  splitAndFinalLetterFromReading,
  greedyDigitFromTrace,
  endingAndDigitFromReading,
  capitalizedNounAfterAdjective,
  unlistedEndingFromReading,
  greedyFunctionTailJoin,
  partialReadingWordEdits,
  penFiveFromTopReading,
  dictionaryJoinFromReading,
  splitFunctionWordJoin,
  tracedFinalComma,
  spaceBetweenDifferentQuotes,
  spaceBetweenSymbolRuns,
  strayParenBeforeCapital,
  lowercaseInitialFromBeam,
  lowercaseShortBeamWord,
  accusativeDer,
  trailingTracedLetter,
  personalNeighborEdits,
  finalizeInkLineText,
  transposedTraceWord,
  inkWords,
  charactersJoiningWords,
  insertedLetterInOneKnownWord,
  oneLetterInALongUnknownWord,
  oneUnknownWordBecomesKnown,
  rewriteSameLengthWord,
  shearReadingRewritesTwoWords,
  stretchedReadingKeepsKnownWords,
  textWithWordEdits,
  widthReadingKeepsKnownWords,
  widthReadingMergesTwoWords,
} from './inkWidthChoice'

export const INK_MANIFEST_FORMAT = 'fanotes-ink-recognizer-v1'
export type InkLanguage = 'de' | 'en'

/** Writer-specific rendering found by `fitInkPersonalStyle`. */
export type InkStyle = {
  penWidth: number
  extraShear: number
  stretchX: number
  scale: number
}

export const DEFAULT_INK_STYLE: InkStyle = { penWidth: 2.6, extraShear: 0, stretchX: 1, scale: 1 }

type FileDescriptor = { file: string; size: number; sha256: string }

export type InkDecoderSettings = {
  lmWeight: number
  wordBonus: number
  unknownWordPenalty: number
  insertionBonus: number
  beamWidth: number
  /** English lines follow the pen more closely than German lines. */
  englishLmWeight?: number
  englishWordBonus?: number
}

/** German keeps the manifest weights. English uses the lighter language-model settings when present. */
export const decoderForLanguage = (decoder: InkDecoderSettings, language: InkLanguage): InkDecoderSettings => ({
  beamWidth: decoder.beamWidth,
  unknownWordPenalty: decoder.unknownWordPenalty,
  insertionBonus: decoder.insertionBonus,
  lmWeight: language === 'en' ? decoder.englishLmWeight ?? decoder.lmWeight : decoder.lmWeight,
  wordBonus: language === 'en' ? decoder.englishWordBonus ?? decoder.wordBonus : decoder.wordBonus,
})

export type InkManifest = {
  format: typeof INK_MANIFEST_FORMAT
  name: string
  version: string
  alphabet: string
  height: number
  frameStride: number
  featureDim: number
  classes: number
  models: { desktop: FileDescriptor & { precision: string } }
  languageModels: Record<InkLanguage, FileDescriptor>
  decoder: InkDecoderSettings
}

export type InkCharacterAlternative = { char: string; confidence: number }

export type InkCharacter = {
  char: string
  /** 0–100 */
  confidence: number
  /** Horizontal span inside the line's model image, 0…1. */
  start: number
  end: number
  /** Page box of the ink under this character, normalized `[x, y, width, height]`. */
  bbox: [number, number, number, number] | null
  alternatives: InkCharacterAlternative[]
}

export type InkLineDebug = {
  image: { width: number; height: number; pixels: Float32Array }
  greedyText: string
  readings: Array<{ text: string; score: number }>
  inferenceMs: number
  decodeMs: number
  frames: number
  secondaryLanguage?: { language: InkLanguage; text: string; score: number }
}

export type InkLine = {
  text: string
  greedyText: string
  /** Other complete readings of the line, best first. */
  alternatives: string[]
  /** 0–100 */
  confidence: number
  bbox: [number, number, number, number]
  /** Indexes into the strokes passed to `recognizeInk`. */
  strokeIndexes: number[]
  characters: InkCharacter[]
  words: number
  knownWords: number
  language: InkLanguage
  /** Read as a formula, part by part: its text is no transcription of one row of ink. */
  formula?: boolean
  debug?: InkLineDebug
}

export type InkRecognitionResult = {
  text: string
  /** 0–100 */
  confidence: number
  lines: InkLine[]
  engine: 'fanotes-ink'
  modelVersion: string
  personalized: boolean
  wordCount: number
  knownWordRatio: number
  /** Ink that was not read: the strokes of each crossed-out word, and those of drawings. `include` reads them too. */
  leftOut: { words: number[][]; drawing: number[] }
  /** Typical line height of the page in source pixels; reused when lines become training data. */
  referenceHeight: number
  timings: { totalMs: number; inferenceMs: number; decodeMs: number; inferCalls?: number; cachedLines?: number }
}

export type InkRecognitionOptions = {
  /** Use the personal style and personal model. Defaults to true. */
  personal?: boolean
  /** Also try the other language's model on lines with few dictionary words. */
  mixedLanguages?: boolean
  debug?: boolean
  /** Polled between the pieces of work; once true the run throws RecognitionCancelled. */
  isCancelled?: () => boolean
  /** Called after each line with the number of lines done and the number of lines on the page. */
  onProgress?: (done: number, total: number) => void
  /** Threads the native model may use (default: half of the cores, at most 4). A page conversion passes fewer. */
  threads?: number
  /** Work in slices and give the event loop back between them (the page conversion). Off: one uninterrupted run. */
  cooperative?: boolean
  /** Reads crossed-out words or drawings as text too (see `leftOut` of the result). All other lines stay as they are. */
  include?: InkInclude
  /** A reading nobody waits for: it ends when another window of the app is in use. */
  background?: boolean
  /** Formula rows are read by the optional formula model where it is installed (the page conversion). */
  formulaModel?: boolean
  /** Both of `include`: for readers that cannot say what they left out, such as the search index. */
  readEverything?: boolean
}

export type InkInclude = { words?: boolean; drawing?: boolean }

type DecodedChar = {
  char: string
  confidence: number
  startFrame: number
  endFrame: number
  alternatives: InkCharacterAlternative[]
}

type Decoded = {
  text: string
  greedyText: string
  confidence: number
  characters: DecodedChar[]
  readings: Array<{ text: string; score: number }>
  frames: number
  knownWords: number
  words: number
}

type GroupedLine = {
  strokes: number[]
  minX: number
  minY: number
  maxX: number
  maxY: number
  bodyHeight: number
}

type Engine = {
  manifest: InkManifest
  alphabet: string
  classes: number
  root: string
  languages: Map<InkLanguage, Promise<void>>
}

const exactWords: Record<InkLanguage, Set<string>> = { de: new Set(), en: new Set() }

// `wordIsKnown` runs for many words per line, and the personal list holds up to 20k words: fold it once per list.
const foldedPersonalCache = new WeakMap<readonly string[], Set<string>>()
const foldedPersonalWords = (list: readonly string[]) => {
  let folded = foldedPersonalCache.get(list)
  if (!folded) {
    folded = new Set(list.map((item) => foldInkWord(item)))
    foldedPersonalCache.set(list, folded)
  }
  return folded
}

const wordIsKnown = (language: InkLanguage, word: string) => {
  const folded = foldInkWord(word)
  if (exactWords[language].has(folded)) return true
  const list = personalWords[language]
  return list ? foldedPersonalWords(list).has(folded) : false
}

const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_LM_BYTES = 24 * 1024 * 1024
/** Per page. A page is read in bands (see recognitionBands), so these only bound memory, not the length of one task. */
const MAX_STROKES = 24_000
const MAX_POINTS = 2_000_000
/** A long unknown word is drawn at other widths only where one of its letters is less certain than this. */
const UNSURE_LONG_WORD = 0.5
/** A line is read again only where a letter is less certain than this. */
const UNSURE_LINE = 0.3
/** The larger size and a single word on its own rarely read better: only where a letter is nearly a guess. */
const UNSURE_WORD = 0.1
/** The first letter is checked at another size only when its capital has at least this confidence. */
const MAYBE_CAPITAL = 0.2
/** Words folded and handed to the decoder between two turns of the event loop (a few milliseconds). */
const WORD_SLICE = 8_000
/** Strokes grouped in one call of the grouping code (about 90 ms). Its text-size estimate is per call, so a page that fits is grouped exactly as before. */
const GROUP_BAND_STROKES = 2_000
const SHA256 = /^[a-f0-9]{64}$/u
const FILE_NAME = /^[a-z0-9][a-z0-9._-]*$/u

let enginePromise: Promise<Engine> | null = null
let personalWords: Partial<Record<InkLanguage, string[]>> = {}
let personalStyle: InkStyle | null = null
let personalModelInstalled = false
/** Class index of the space in the loaded model (alphabet index + 1); 0 until a manifest is read. */
let spaceClass = 0
/** Counts native model runs; recognizeInk reports the difference as `inferCalls`. */
let inferCallCount = 0
/** Changes whenever the personal vocabulary, style or model changes: a cached line is only valid within one epoch. */
let personalEpoch = 0

type CachedInkLine = Omit<InkLine, 'strokeIndexes'>
/**
 * A line as it was read. Null: nothing could be read in it. Its boxes are page pixels from the line's own corner, so it is found
 * again after the page grew or the line moved. `freeOfReference`: its picture does not depend on the typical line height.
 */
type RememberedInkLine = { line: CachedInkLine | null; reference: number; freeOfReference: boolean }
/** A short line is drawn relative to the typical line height: within this ratio the reading of it still counts. */
const REFERENCE_TOLERANCE = 0.05
const LINE_CACHE_LIMIT = 4_000
/** Lines read before, by their ink and every setting that shapes the reading. The same ink is never read twice. */
const lineCache = new Map<string, RememberedInkLine>()

const fnv = (bytes: Uint8Array, seed: number) => {
  let hash = seed >>> 0
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index]
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash
}
/** Left and top of a packed line, in page pixels. */
const packedCorner = (packed: Float64Array): [number, number] => {
  let left = Infinity
  let top = Infinity
  for (let at = 0; at < packed.length;) {
    const end = at + 1 + packed[at] * 2
    for (at += 1; at < end; at += 2) {
      left = Math.min(left, packed[at])
      top = Math.min(top, packed[at + 1])
    }
  }
  return [left, top]
}
/**
 * A 64-bit fingerprint of a packed line, as hex: its shape in sixteenths of a page pixel, wherever it stands. A page that grew
 * rescales every stored point, which changes the last digits but not the ink.
 */
export const inkLineFingerprint = (packed: Float64Array) => {
  const [left, top] = packedCorner(packed)
  const shape = new Int32Array(packed.length)
  for (let at = 0; at < packed.length;) {
    const end = at + 1 + packed[at] * 2
    shape[at] = packed[at]
    for (at += 1; at < end; at += 2) {
      shape[at] = Math.round((packed[at] - left) * 16)
      shape[at + 1] = Math.round((packed[at + 1] - top) * 16)
    }
  }
  const bytes = new Uint8Array(shape.buffer)
  return `${fnv(bytes, 2166136261).toString(16)}${fnv(bytes, 3323198485).toString(16)}${packed.length.toString(16)}`
}

/** True when the native sidecar is reachable, i.e. the desktop app. */
export const inkRecognitionAvailable = () => typeof window.fanotes?.recognizeInkLine === 'function'

const requireNative = () => {
  const native = window.fanotes?.recognizeInkLine
  if (!native) throw new Error('Die Stifterkennung ist nur in der FaNotes-Desktop-App verfügbar.')
  return native
}

const assetRoot = () => window.fanotes.platform === 'web'
  ? new URL('./ocr/', document.baseURI).href
  : 'fanotes-model://local/'

const isDescriptor = (value: unknown, maximum: number): value is FileDescriptor => {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<FileDescriptor>
  return typeof candidate.file === 'string'
    && FILE_NAME.test(candidate.file)
    && Number.isSafeInteger(candidate.size)
    && Number(candidate.size) > 0
    && Number(candidate.size) <= maximum
    && typeof candidate.sha256 === 'string'
    && SHA256.test(candidate.sha256)
}

export const isInkManifest = (value: unknown): value is InkManifest => {
  if (!value || typeof value !== 'object') return false
  const manifest = value as Partial<InkManifest>
  const decoder = manifest.decoder as Partial<InkDecoderSettings> | undefined
  return manifest.format === INK_MANIFEST_FORMAT
    && typeof manifest.name === 'string'
    && typeof manifest.version === 'string'
    && typeof manifest.alphabet === 'string'
    && Array.from(manifest.alphabet).length + 1 === manifest.classes
    && manifest.height === 64
    && manifest.frameStride === 4
    && Number.isSafeInteger(manifest.featureDim)
    && isDescriptor(manifest.models?.desktop, 64 * 1024 * 1024)
    && isDescriptor(manifest.languageModels?.de, MAX_LM_BYTES)
    && isDescriptor(manifest.languageModels?.en, MAX_LM_BYTES)
    && !!decoder
    && ['lmWeight', 'wordBonus', 'unknownWordPenalty', 'insertionBonus', 'beamWidth']
      .every((key) => Number.isFinite(decoder[key as keyof InkDecoderSettings]))
    && (decoder.englishLmWeight === undefined || Number.isFinite(decoder.englishLmWeight))
    && (decoder.englishWordBonus === undefined || Number.isFinite(decoder.englishWordBonus))
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, '0')).join('')

const fetchVerified = async (url: URL, descriptor: FileDescriptor) => {
  const response = await fetch(url, { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`Das lokale Handschriftmodell ist nicht verfügbar (${response.status}).`)
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength !== descriptor.size) throw new Error('Das lokale Handschriftmodell ist unvollständig.')
  if (hex(await globalThis.crypto.subtle.digest('SHA-256', buffer)) !== descriptor.sha256) {
    throw new Error('Das lokale Handschriftmodell hat die Integritätsprüfung nicht bestanden.')
  }
  return new Uint8Array(buffer)
}

const readManifest = async (root: string): Promise<InkManifest> => {
  const response = await fetch(new URL('fanotes-ink/manifest.json', root), { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`Das Handschriftmodell-Manifest fehlt (${response.status}).`)
  const bytes = await response.arrayBuffer()
  if (!bytes.byteLength || bytes.byteLength > MAX_MANIFEST_BYTES) throw new Error('Das Handschriftmodell-Manifest ist beschädigt.')
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as unknown
  if (!isInkManifest(manifest)) throw new Error('Das Handschriftmodell-Manifest ist ungültig.')
  return manifest
}

const loadEngine = () => {
  enginePromise ??= (async () => {
    requireNative()
    await loadRecogWasm()
    const root = assetRoot()
    const manifest = await readManifest(root)
    spaceClass = Array.from(manifest.alphabet).indexOf(' ') + 1
    return {
      manifest,
      alphabet: manifest.alphabet,
      classes: manifest.classes,
      root,
      languages: new Map<InkLanguage, Promise<void>>(),
    }
  })().catch((error) => {
    enginePromise = null
    throw error
  })
  return enginePromise
}

const ensureLanguage = (engine: Engine, language: InkLanguage, gate?: RecognitionGate) => {
  let loading = engine.languages.get(language)
  if (!loading) {
    loading = (async () => {
      const descriptor = engine.manifest.languageModels[language]
      const [bytes, spelling] = await Promise.all([
        fetchVerified(new URL(descriptor.file, new URL('fanotes-ink/', engine.root)), descriptor),
        window.fanotes.loadSpellingResources().catch(() => null),
      ])
      setInkLanguageModel(language, bytes)
      if (spelling) setInkLexicon(language, spelling[language], spelling.manifest.languages[language].bitCount)
      const candidates = await window.fanotes.loadSpellingWordCandidates(language).catch(() => null)
      if (candidates?.bytes?.byteLength) {
        const text = new TextDecoder().decode(candidates.bytes)
        const words = text.split('\n').filter((word) => word.length > 0)
        // Folding a hundred thousand words, or handing them to the decoder, is a long task of its own: do both in slices.
        const folded = new Set<string>()
        for (let from = 0; from < words.length; from += WORD_SLICE) {
          const slice = words.slice(from, from + WORD_SLICE)
          for (const word of slice) folded.add(foldInkWord(word))
          addInkExactWords(language, slice.join('\n'), from === 0)
          await gate?.()
        }
        exactWords[language] = folded
      }
      setInkPersonalWords(language, personalWords[language] ?? [])
    })().catch((error) => {
      engine.languages.delete(language)
      throw error
    })
    engine.languages.set(language, loading)
  }
  return loading
}

/** Words the decoder treats as known in addition to the dictionary (lower-cased). */
export const setInkPersonalVocabulary = (language: InkLanguage, words: readonly string[]) => {
  const cleaned = [...new Set(words
    .map((word) => word.normalize('NFC').toLocaleLowerCase(language === 'de' ? 'de-CH' : 'en-US'))
    .filter((word) => /^\p{L}[\p{L}'-]{0,47}$/u.test(word)))]
    .slice(0, 20_000)
  personalWords = { ...personalWords, [language]: cleaned }
  personalEpoch += 1
  if (enginePromise) void enginePromise.then((engine) => {
    if (engine.languages.has(language)) {
      ensureRecogWasm()
      setInkPersonalWords(language, cleaned)
    }
  }).catch(() => undefined)
}

/** Writer style used for every line while personalization is on; `null` restores the default. */
export const setInkPersonalStyle = (style: InkStyle | null) => {
  personalStyle = style
  personalEpoch += 1
}

/** Records whether a fine-tuned personal model is installed natively (toggles personal inference). */
export const setInkPersonalModelInstalled = (installed: boolean) => {
  personalModelInstalled = installed
  personalEpoch += 1
}

export const inkPersonalState = () => ({ style: personalStyle, model: personalModelInstalled })

const usableStrokeIndexes = (strokes: Stroke[]) => {
  const indexes: number[] = []
  let points = 0
  strokes.forEach((stroke, index) => {
    if (!stroke.points.length || indexes.length >= MAX_STROKES) return
    if (stroke.points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return
    points += stroke.points.length
    if (points <= MAX_POINTS) indexes.push(index)
  })
  return indexes
}

/** False for a page over the limits above: the rest of its strokes is not read. */
export const inkReadsWhole = (strokes: Stroke[]) => strokes.length <= MAX_STROKES && strokes.reduce((sum, stroke) => sum + stroke.points.length, 0) <= MAX_POINTS

const packStrokes = (strokes: Stroke[], indexes: readonly number[], sourceWidth: number, sourceHeight: number) => {
  let count = 0
  for (const index of indexes) count += 1 + strokes[index].points.length * 2
  const packed = new Float64Array(count)
  let offset = 0
  for (const index of indexes) {
    const points = strokes[index].points
    packed[offset] = points.length
    offset += 1
    for (const point of points) {
      packed[offset] = point.x * sourceWidth
      packed[offset + 1] = point.y * sourceHeight
      offset += 2
    }
  }
  return packed
}

const stretchPacked = (packed: Float64Array, stretchX: number) => {
  if (stretchX === 1) return packed
  const out = Float64Array.from(packed)
  for (let offset = 0; offset < out.length;) {
    const count = out[offset]
    for (let index = 0; index < count; index += 1) out[offset + 1 + index * 2] *= stretchX
    offset += 1 + count * 2
  }
  return out
}

const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  return sorted[Math.floor(sorted.length / 2)]
}

const groupPacked = (strokes: Stroke[], indexes: readonly number[], sourceWidth: number, sourceHeight: number) => (
  JSON.parse(inkGroupLines(packStrokes(strokes, indexes, sourceWidth, sourceHeight))) as GroupedLine[])

const pagePath = (stroke: Stroke, sourceWidth: number, sourceHeight: number) => (
  stroke.points.map((point) => ({ x: point.x * sourceWidth, y: point.y * sourceHeight })))

const pageBox = (stroke: Stroke, sourceWidth: number, sourceHeight: number): InkBox => {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const point of stroke.points) {
    box.left = Math.min(box.left, point.x * sourceWidth)
    box.right = Math.max(box.right, point.x * sourceWidth)
    box.top = Math.min(box.top, point.y * sourceHeight)
    box.bottom = Math.max(box.bottom, point.y * sourceHeight)
  }
  return box
}

const groupPaths = (paths: readonly InkPath[]) => {
  const packed: number[] = []
  for (const path of paths) {
    packed.push(path.length)
    for (const point of path) packed.push(point.x, point.y)
  }
  return JSON.parse(inkGroupLines(Float64Array.from(packed))) as GroupedLine[]
}

/**
 * A raised digit that stands in a "line" of its own goes back to the character it is raised beside, and a formula that fell
 * apart at a plus or an equals sign is one line again.
 */
const withLoosePieces = (paths: readonly InkPath[], boxes: readonly InkBox[], lines: GroupedLine[], size: number): GroupedLine[] => {
  const open = [...lines]
  const allRaised = (line: GroupedLine, piece: GroupedLine) => {
    const raised = new Set(raisedGroups(boxes, [...line.strokes, ...piece.strokes], size).flat())
    return piece.strokes.every((index) => raised.has(index))
  }
  for (const piece of lines) {
    if (piece.strokes.length > 8 || piece.strokes.some((index) => boxes[index].bottom - boxes[index].top > size * 1.5)) continue
    const home = open.find((line) => line !== piece && line.strokes.length > piece.strokes.length && line.maxY - line.minY < size * 5 && piece.minX > line.minX && piece.minX < line.maxX + size * 1.2
      && piece.maxY > line.minY - size * 0.6 && piece.minY < line.maxY
      && allRaised(line, piece))
    if (!home) continue
    open[open.indexOf(home)] = enclosing(boxes, [...home.strokes, ...piece.strokes])
    open.splice(open.indexOf(piece), 1)
  }
  for (let joined = true; joined;) {
    joined = false
    for (const left of open) {
      const right = open.find((line) => {
        const gap = line.minX - left.maxX
        if (line === left || gap < -size * 0.3 || gap > size * 3) return false
        if (Math.min(line.maxY, left.maxY) - Math.max(line.minY, left.minY) < Math.min(line.maxY - line.minY, left.maxY - left.minY) * 0.5) return false
        return inkSigns(paths, boxes, [...left.strokes, ...line.strokes], size, false).some((sign) => /[=+±]/u.test(sign.char)
          && (Math.abs(sign.box.right - left.maxX) < size * 0.2 || Math.abs(sign.box.left - line.minX) < size * 0.2))
      })
      if (!right) continue
      open[open.indexOf(left)] = enclosing(boxes, [...left.strokes, ...right.strokes])
      open.splice(open.indexOf(right), 1)
      joined = true
      break
    }
  }
  return open
}

/** The lines of one block of writing. A fraction and a root are kept together: for the grouper they are one letter in the row. */
const groupBlock = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], drawn: readonly InkBox[]): GroupedLine[] => {
  const size = digitHeight(boxes, members)
  const parts = formulaParts(paths, boxes, members, size)
  const own = (lines: GroupedLine[]) => lines.map((line) => ({ ...line, strokes: line.strokes.map((at) => members[at]) }))
  if (!parts.length) return withLoosePieces(paths, boxes, own(repairInkLines(members.map((index) => boxes[index]), groupPaths(members.map((index) => paths[index])), drawn)), size)
  const inPart = new Set(parts.flatMap(partStrokes))
  const items = [
    ...members.filter((index) => !inPart.has(index)).map((index) => ({ strokes: [index], path: paths[index], box: boxes[index] })),
    ...parts.map((part) => {
      const level = part.kind === 'fraction' ? (boxes[part.bar].top + boxes[part.bar].bottom) / 2 : part.box.bottom - size * 0.7
      const [top, bottom] = [level - size * 0.7, level + size * 0.7]
      const steps = Math.max(1, Math.ceil((part.box.right - part.box.left) / (size * 0.5)))
      const path = Array.from({ length: steps + 1 }, (_, at) => ({ x: part.box.left + ((part.box.right - part.box.left) * at) / steps, y: at % 2 ? top : bottom }))
      return { strokes: partStrokes(part), path, box: { left: part.box.left, right: part.box.right, top, bottom } }
    }),
  ].sort((first, second) => Math.min(...first.strokes) - Math.min(...second.strokes))
  return withLoosePieces(paths, boxes, repairInkLines(items.map((item) => item.box), groupPaths(items.map((item) => item.path)), drawn)
    .map((line) => enclosing(boxes, line.strokes.flatMap((at) => items[at].strokes))), size)
}

/** The lines of `members` in reading order; the inside of a drawn box is a block of its own, and so is each of two columns. */
const blockLines = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], frames: readonly DrawnShape[], drawn: readonly InkBox[]): GroupedLine[] => {
  const within = (box: InkBox, frame: DrawnShape) => {
    const [x, y] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2]
    return x > frame.box.left && x < frame.box.right && y > frame.box.top && y < frame.box.bottom
  }
  const outermost = frames.filter((frame) => !frames.some((other) => other !== frame && within(frame.box, other)))
  const framed = outermost.map((frame) => ({ frame, members: members.filter((index) => within(boxes[index], frame)), frames: frames.filter((other) => other !== frame && within(other.box, frame)) }))
  const inFrame = new Set(framed.flatMap((entry) => entry.members))
  const outer = members.filter((index) => !inFrame.has(index))
  let lines = outer.length ? groupBlock(paths, boxes, outer, drawn) : []
  const lineHeight = shapeLineHeight(members.map((index) => boxes[index]), typicalLineHeight(boxes, lines))
  // The boxes stand for their ink while the columns are looked for.
  const withFrames = [...boxes, ...outermost.map((frame) => frame.box)]
  const columns = outer.length ? pageColumns(withFrames, lines, new Set(outermost.map((_, at) => boxes.length + at)), lineHeight) : null
  if (columns) {
    const part = (side: number[]) => {
      const inner = side.filter((index) => index >= boxes.length).map((index) => framed[index - boxes.length])
      const strokes = [...side.filter((index) => index < boxes.length), ...inner.flatMap((entry) => entry.members)].sort((first, second) => first - second)
      return { strokes, frames: inner.length, lines: strokes.length ? blockLines(paths, boxes, strokes, inner.flatMap((entry) => [entry.frame, ...entry.frames]), drawn) : [] }
    }
    const [above, left, right, below] = [part(columns.above), part(columns.left), part(columns.right), part(columns.below)]
    // A table written row by row is read that way; a page with boxes in a column is no table.
    const middle = (Math.max(...columns.left.map((index) => withFrames[index].right)) + Math.min(...columns.right.map((index) => withFrames[index].left))) / 2
    const ruled = drawn.some((box) => box.right - box.left >= lineHeight * 4 && box.bottom - box.top <= (box.right - box.left) * 0.08 && box.left < middle && box.right > middle && box.top > columns.from && box.top < columns.to)
    const table = ruled || !left.frames && !right.frames && (!writtenApart(left.strokes, right.strokes) || isWordList(boxes, left.lines, right.lines))
    return [...above.lines, ...(table ? byRows([...left.lines, ...right.lines]) : [...left.lines, ...right.lines]), ...below.lines]
  }
  for (const { frame, members: inside, frames: inner } of [...framed].sort((first, second) => first.frame.box.top - second.frame.box.top)) {
    if (!inside.length) continue
    const { box } = frame
    const beside = (line: GroupedLine) => Math.min(line.maxY, box.bottom) - Math.max(line.minY, box.top) >= (line.maxY - line.minY) * 0.5
    // What stands at both sides of a box is not one line.
    lines = lines.flatMap((line) => {
      if (!beside(line) || line.minX > box.left || line.maxX < box.right) return [line]
      const [before, after] = [true, false].map((first) => line.strokes.filter((index) => ((boxes[index].left + boxes[index].right) / 2 < (box.left + box.right) / 2) === first))
      return before.length && after.length ? [enclosing(boxes, before), enclosing(boxes, after)] : [line]
    })
    const next = lines.findIndex((line) => (beside(line) ? line.minX > (box.left + box.right) / 2 : (line.minY + line.maxY) / 2 > box.bottom))
    lines.splice(next < 0 ? lines.length : next, 0, ...blockLines(paths, boxes, inside, inner, drawn))
  }
  return lines
}

/**
 * Groups the strokes `indexes` into text lines: the grouper's lines, repaired (see inkLineRepair). Strokes of a drawing
 * are in no line but in `drawing`. They are not read; the ink itself is never touched. Yields between the long steps.
 */
function* groupingSteps(strokes: Stroke[], indexes: readonly number[], sourceWidth: number, sourceHeight: number, drawing: number[] | null): Generator<void, GroupedLine[], void> {
  const boxes = indexes.map((index) => pageBox(strokes[index], sourceWidth, sourceHeight))
  let lines = groupPacked(strokes, indexes, sourceWidth, sourceHeight)
  const local = (list: GroupedLine[]) => list.map((line) => ({ ...line, strokes: line.strokes.map((at) => indexes[at]) }))
  if (!drawing) {
    yield
    return local(repairInkLines(boxes, lines))
  }
  const paths = indexes.map((index) => pagePath(strokes[index], sourceWidth, sourceHeight))
  let lineHeight = typicalLineHeight(boxes, lines)
  yield
  const pieced = isPieced(paths, paths.map((_, at) => at))
  const shapes = pieced ? { frames: [], figures: [] } : drawnShapes(paths, boxes, shapeLineHeight(boxes, lineHeight))
  const drawn = new Set([...shapes.frames, ...shapes.figures].flatMap((shape) => shape.strokes))
  let text = indexes.map((_, at) => at).filter((at) => !drawn.has(at))
  const regroup = (members: readonly number[]) => groupPacked(strokes, members.map((at) => indexes[at]), sourceWidth, sourceHeight)
  const boxesOf = (members: readonly number[]) => members.map((at) => boxes[at])
  if (drawn.size) {
    yield
    lines = regroup(text)
    lineHeight = typicalLineHeight(boxesOf(text), lines)
  }
  // The lines of a grid can tie all its rows into one tall "line": then measure the writing without them.
  const tall = new Set(farTallerStrokes(boxesOf(text), lineHeight).map((at) => text[at]))
  if (tall.size) {
    yield
    const rest = text.filter((at) => !tall.has(at))
    lineHeight = Math.min(lineHeight, typicalLineHeight(boxesOf(rest), regroup(rest)))
  }
  yield
  const figures = new Set(figureStrokes(text.map((at) => paths[at]), boxesOf(text), lineHeight).map((at) => text[at]))
  if (figures.size) text = text.filter((at) => !figures.has(at))
  drawing.push(...[...drawn, ...figures].map((at) => indexes[at]))
  if (!text.length) return []
  yield
  if (pieced) return local(repairInkLines(boxesOf(text), regroup(text)).map((line) => ({ ...line, strokes: line.strokes.map((at) => text[at]) })))
  return local(blockLines(paths, boxes, text, shapes.frames, boxesOf([...figures])))
}

/** Groups page strokes into recognition lines (indexes into `strokes`). Strokes of drawings go to `drawing`; null: there are none. */
export const groupInkLines = (strokes: Stroke[], sourceWidth: number, sourceHeight: number, drawing: number[] | null = []): GroupedLine[] => {
  ensureRecogWasm()
  const usable = usableStrokeIndexes(strokes)
  if (!usable.length) return []
  const steps = groupingSteps(strokes, usable, sourceWidth, sourceHeight, drawing)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/**
 * `groupInkLines` for a big page: the strokes are grouped one band of the page at a time (see recognitionBands), so no single
 * call runs long and the cost grows with the page, not with its square. A page of at most GROUP_BAND_STROKES strokes is one band.
 */
const groupInkLinesInBands = async (strokes: Stroke[], sourceWidth: number, sourceHeight: number, gate: RecognitionGate, drawing: number[] | null) => {
  ensureRecogWasm()
  const usable = usableStrokeIndexes(strokes)
  const grouped: GroupedLine[] = []
  for (const band of recognitionBands(strokes, usable, sourceHeight, GROUP_BAND_STROKES)) {
    const steps = groupingSteps(strokes, band, sourceWidth, sourceHeight, drawing)
    for (;;) {
      await gate()
      const step = steps.next()
      if (!step.done) continue
      grouped.push(...step.value)
      break
    }
  }
  return grouped
}

type LineImage = { image: Float32Array; width: number; packed: Float64Array; stretchX: number }

/** Factor that maps boxes measured on a rendered line image back to page space. Taken from the image itself so a later variant cannot leave a stale stretch behind. */
export const boxUnstretchFor = (image: { stretchX: number }) => 1 / image.stretchX

const renderLine = (packed: Float64Array, reference: number, style: InkStyle): LineImage | null => {
  const stretched = stretchPacked(packed, style.stretchX)
  const raw = inkLineImage(stretched, reference, style.penWidth, style.extraShear, style.scale)
  return raw.length < 3 ? null : { image: raw.subarray(2), width: raw[0], packed: stretched, stretchX: style.stretchX }
}

const HEIGHT = 64

/** Runs the line model. `gaps` adds word-gap evidence (see inkWordGaps); training losses keep the raw output. */
const infer = async (image: LineImage, threads: number, personal: boolean, gaps = true, gate?: RecognitionGate, background = false) => {
  await gate?.()
  inferCallCount += 1
  const result = await requireNative()({
    input: image.image,
    width: image.width,
    height: HEIGHT,
    threads,
    model: personal ? 'personal' : 'base',
    ...(background ? { background } : {}),
  })
  if (!result) throw new RecognitionCancelled()
  await gate?.()
  const logits = result.logits
  const dims = result.dims
  if (
    result.engine !== 'fanotes-ink'
    || !(logits instanceof Float32Array)
    || !Array.isArray(dims)
    || dims.length !== 3
  ) throw new Error('Die native Stifterkennung hat kein lesbares Ergebnis geliefert.')
  const marked = gaps
    ? withWordGapSpaces(logits, dims[1], dims[2], spaceClass, { pixels: image.image, width: image.width, height: HEIGHT })
    : logits
  return { logits: marked, frames: dims[1], classes: dims[2] }
}

const decodeLine = (engine: Engine, logits: Float32Array, language: InkLanguage, settings: InkDecoderSettings): Decoded => JSON.parse(inkDecode(
  logits,
  engine.classes,
  engine.alphabet,
  language,
  JSON.stringify({
    beamWidth: settings.beamWidth,
    lmWeight: settings.lmWeight,
    wordBonus: settings.wordBonus,
    unknownWordPenalty: settings.unknownWordPenalty,
    insertionBonus: settings.insertionBonus,
    nBest: 5,
  }),
)) as Decoded

/** Text normalization shared with training: typographic quotes become ASCII, ß stays a letter. */
export const normalizeInkText = (value: string) => value
  .normalize('NFC')
  .replace(/[„“”«»]/gu, '"')
  .replace(/[‚‘’´`]/gu, "'")
  .replace(/\s+/gu, ' ')
  .trim()

const cropPacked = (packed: Float64Array, minX: number, maxX: number): Float64Array | null => {
  const chunks: Float64Array[] = []
  let total = 0
  for (let offset = 0; offset < packed.length;) {
    const count = packed[offset]
    const end = offset + 1 + count * 2
    let lo = Infinity
    let hi = -Infinity
    for (let index = 0; index < count; index += 1) {
      const x = packed[offset + 1 + index * 2]
      lo = Math.min(lo, x)
      hi = Math.max(hi, x)
    }
    const center = (lo + hi) / 2
    if (center >= minX - 3 && center <= maxX + 3) {
      chunks.push(packed.subarray(offset, end))
      total += end - offset
    }
    offset = end
  }
  if (chunks.length < 2) return null
  const out = new Float64Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return out
}

const wordSpan = (
  characters: Array<{ char: string }>,
  index: number,
  boxes: Float64Array,
): { minX: number; maxX: number } | null => {
  const runs: Array<{ start: number; end: number }> = []
  let cursor = 0
  while (cursor < characters.length) {
    if (!/[A-Za-zÄÖÜäöüß]/u.test(characters[cursor].char)) {
      cursor += 1
      continue
    }
    const start = cursor
    while (cursor < characters.length && /[A-Za-zÄÖÜäöüß]/u.test(characters[cursor].char)) cursor += 1
    runs.push({ start, end: cursor })
  }
  const run = runs[index]
  if (!run) return null
  let minX = Infinity
  let maxX = -Infinity
  for (let glyph = run.start; glyph < run.end; glyph += 1) {
    const left = boxes[glyph * 4]
    const right = boxes[glyph * 4 + 2]
    if (!Number.isFinite(left) || !Number.isFinite(right)) continue
    minX = Math.min(minX, left)
    maxX = Math.max(maxX, right)
  }
  return Number.isFinite(minX) ? { minX, maxX } : null
}

/** Share of the characters of `word` that stand in the same order in `read`. */
const sharedLetters = (word: string, read: string) => {
  const letters = Array.from(read.toLowerCase())
  let row = new Array<number>(letters.length + 1).fill(0)
  for (const char of word.toLowerCase()) {
    const next = [0]
    for (let at = 1; at < row.length; at += 1) next.push(Math.max(row[at], next[at - 1], letters[at - 1] === char ? row[at - 1] + 1 : 0))
    row = next
  }
  return row[letters.length] / Math.max(1, [...word].length)
}

/** One row of a formula. Words in it are read as words, what stands between them with the characters of formulas only. */
const rowReading = (engine: Engine, logits: Float32Array, image: LineImage, reference: number, style: InkStyle, language: InkLanguage, raised: boolean, words = true): PlacedChar[] => {
  const settings = decoderForLanguage(engine.manifest.decoder, language)
  const { logits: biased, kept } = biasedLogits(logits, engine.classes, formulaBias(engine.alphabet, raised))
  const formula = decodeLine(engine, biased, language, { ...settings, ...FORMULA_DECODER })
  const sure = formula.characters.map((character) => {
    // A sign the model itself did not see is unsure, however clear it is among the signs of formulas.
    let share = 0
    for (let frame = character.startFrame; frame < Math.max(character.endFrame, character.startFrame + 1); frame += 1) share = Math.max(share, kept[frame] ?? 0)
    return { ...character, confidence: character.confidence * share }
  })
  let characters: Array<DecodedChar & { fixed?: boolean }> = sure
  if (raised && !sure.length) {
    // A small sign on its own can stay under the model's "nothing here": its best guess, marked as unsure.
    let best = { frame: 0, index: 0, value: -Infinity }
    biased.forEach((value, at) => { if (at % engine.classes && value > best.value) best = { frame: Math.floor(at / engine.classes), index: at % engine.classes, value } })
    if (best.index) characters = [{ char: Array.from(engine.alphabet)[best.index - 1], confidence: 0.3, startFrame: best.frame, endFrame: best.frame + 1, alternatives: [] }]
  }
  if (!raised && words) {
    const text = decodeLine(engine, logits, language, settings)
    const spelled = text.characters.map((character) => character.char).join('')
    if (spelled === text.text && Array.from(spelled).length === text.characters.length) {
      const units = Array.from(spelled)
      const known: Array<[number, number]> = []
      for (let at = 0; at < units.length; at += 1) {
        const from = at
        while (at < units.length && /[\p{L}]/u.test(units[at])) at += 1
        const word = units.slice(from, at).join('')
        if (at - from >= 3 && wordIsKnown(language, word) && /\p{L}{3}/u.test(text.greedyText)) known.push([from, at])
      }
      if (known.some(([from, to]) => to - from >= 4)) {
        const [first, last] = [known[0], known[known.length - 1]]
        const [start, end] = [text.characters[first[0]].startFrame, text.characters[last[1] - 1].endFrame]
        const space = (character: DecodedChar): DecodedChar => ({ ...character, char: ' ', confidence: 1, alternatives: [] })
        const before = sure.filter((character) => character.endFrame <= start)
        const after = sure.filter((character) => character.startFrame >= end)
        const middle = text.characters.slice(first[0], last[1]).map((character) => ({ ...character, fixed: true }))
        characters = [...before, ...(before.length ? [space(middle[0])] : []), ...middle, ...(after.length ? [space(after[0])] : []), ...after]
      }
    }
  }
  const spans = new Uint32Array(characters.flatMap((character) => [character.startFrame, character.endFrame]))
  const found = inkSpanBoxes(image.packed, reference, style.penWidth, style.extraShear, style.scale, spans)
  const unstretch = boxUnstretchFor(image)
  return characters.map((character, index) => ({
    char: character.char,
    confidence: character.confidence,
    alternatives: character.alternatives,
    fixed: character.fixed,
    box: Number.isFinite(found[index * 4])
      ? { left: found[index * 4] * unstretch, top: found[index * 4 + 1], right: found[index * 4 + 2] * unstretch, bottom: found[index * 4 + 3] }
      : null,
  }))
}

/** `decoded` without repeated or edge spaces (a word gap and the model's own space can both appear). */
const collapseSpaces = (decoded: Decoded): Decoded => {
  const characters = decoded.characters.filter((character, index, all) => (
    character.char !== ' ' || (index > 0 && index < all.length - 1 && all[index - 1].char !== ' ')
  ))
  if (characters.length === decoded.characters.length) return decoded
  return { ...decoded, characters, text: characters.map((character) => character.char).join('') }
}

/** `decoded` with raised digits written as exponents (`mc2` → `mc²`), or null when there are none. */
const raisedExponents = (decoded: Decoded, image: LineImage, reference: number, style: InkStyle): Decoded | null => {
  const chars = decoded.characters.map((character) => character.char)
  if (chars.join('') !== decoded.text) return null
  const spans = new Uint32Array(decoded.characters.flatMap((character) => [character.startFrame, character.endFrame]))
  const boxes = inkSpanBoxes(image.packed, reference, style.penWidth, style.extraShear, style.scale, spans)
  const raised = raisedExponentIndexes(chars, boxes)
  if (!raised.size) return null
  const characters = decoded.characters.map((character, index) => (
    raised.has(index) ? { ...character, char: raised.get(index)! } : character
  ))
  return { ...decoded, characters, text: characters.map((character) => character.char).join('') }
}

/** Nats of CTC loss a personal word may cost over the reading: the writer has used it before. */
const PERSONAL_PRIOR = 2.5

/**
 * `decoded` with unknown words replaced by close words of the personal vocabulary where the line
 * model's CTC loss of the whole line stays within PERSONAL_PRIOR of the reading. Null when nothing
 * changes or the characters do not spell the text.
 */
const withPersonalWords = (
  engine: Engine,
  decoded: Decoded,
  logits: Float32Array,
  classes: number,
  personal: readonly string[],
  known: (word: string) => boolean,
): Decoded | null => {
  if (decoded.characters.map((character) => character.char).join('') !== decoded.text) return null
  const candidates = personalCandidates(decoded.text, personal, known)
  if (!candidates.length) return null
  const lossOf = (text: string) => {
    const labels = encodeInkLabels(engine.alphabet, text)
    return labels ? inkCtcLoss(logits, classes, labels) : Number.POSITIVE_INFINITY
  }
  const current = lossOf(decoded.text)
  if (!Number.isFinite(current)) return null
  const scored = candidates
    .map((candidate) => ({
      candidate,
      loss: lossOf(decoded.text.slice(0, candidate.start) + candidate.to + decoded.text.slice(candidate.end)),
    }))
    .filter(({ loss }) => loss <= current + PERSONAL_PRIOR)
    .sort((a, b) => a.loss - b.loss)
  const chosen: PersonalCandidateLike[] = []
  for (const { candidate } of scored) {
    if (chosen.some((other) => candidate.start < other.end && other.start < candidate.end)) continue
    chosen.push(candidate)
  }
  if (!chosen.length) return null
  let characters: Decoded['characters'] | null = decoded.characters
  let text = decoded.text
  for (const candidate of chosen.sort((a, b) => b.start - a.start)) {
    characters = characters && replaceCharacterSpan(characters, candidate.start, candidate.end, candidate.to)
    text = text.slice(0, candidate.start) + candidate.to + text.slice(candidate.end)
  }
  return characters ? { ...decoded, characters, text } : null
}

type PersonalCandidateLike = { start: number; end: number; to: string }

const lineBox = (line: GroupedLine, sourceWidth: number, sourceHeight: number): [number, number, number, number] => [
  Math.max(0, line.minX / sourceWidth),
  Math.max(0, line.minY / sourceHeight),
  Math.max(0, (line.maxX - line.minX) / sourceWidth),
  Math.max(0, (line.maxY - line.minY) / sourceHeight),
]

const penTime = (stroke: Stroke): PenTime => [stroke.points[0].t, stroke.points[stroke.points.length - 1].t]

/** `line` without its crossed-out words, which go to `words`. Null when nothing else is in it. */
export const withoutCrossedOut = (strokes: Stroke[], line: GroupedLine, sourceWidth: number, sourceHeight: number, words: number[][]): GroupedLine | null => {
  const boxes = line.strokes.map((index) => pageBox(strokes[index], sourceWidth, sourceHeight))
  const found = crossedOutWords(
    line.strokes.map((index) => pagePath(strokes[index], sourceWidth, sourceHeight)),
    boxes,
    line.strokes.map((index) => penTime(strokes[index])),
    { ...line, strokes: line.strokes.map((_, at) => at) },
  )
  if (!found.length) return line
  words.push(...found.map((word) => word.map((at) => line.strokes[at])))
  const struck = new Set(found.flat())
  const kept = line.strokes.map((_, at) => at).filter((at) => !struck.has(at))
  if (!kept.length) return null
  return {
    ...line,
    strokes: kept.map((at) => line.strokes[at]),
    minX: Math.min(...kept.map((at) => boxes[at].left)),
    minY: Math.min(...kept.map((at) => boxes[at].top)),
    maxX: Math.max(...kept.map((at) => boxes[at].right)),
    maxY: Math.max(...kept.map((at) => boxes[at].bottom)),
  }
}

/**
 * The lines to read, and what they leave out. The page is grouped the same way whatever is included: a crossed-out word goes
 * back into its line, a drawing is grouped on its own and stands before the first line below it.
 */
export const inkLinesToRead = async (strokes: Stroke[], sourceWidth: number, sourceHeight: number, gate: RecognitionGate, include: InkInclude = {}) => {
  const leftOut: InkRecognitionResult['leftOut'] = { words: [], drawing: [] }
  const grouped = await groupInkLinesInBands(strokes, sourceWidth, sourceHeight, gate, leftOut.drawing)
  const reference = median(grouped.filter((line) => line.strokes.length >= 2).map((line) => line.maxY - line.minY))
  const lines: GroupedLine[] = []
  for (const whole of grouped) {
    await gate()
    const line = include.words ? whole : withoutCrossedOut(strokes, whole, sourceWidth, sourceHeight, leftOut.words)
    if (line) lines.push(line)
  }
  if (include.drawing && leftOut.drawing.length) {
    const drawing = leftOut.drawing.splice(0)
    const own = await groupInkLinesInBands(drawing.map((index) => strokes[index]), sourceWidth, sourceHeight, gate, null)
    for (const line of own) {
      const level = line.minY + line.maxY
      const below = lines.findIndex((other) => other.minY + other.maxY > level)
      lines.splice(below < 0 ? lines.length : below, 0, { ...line, strokes: line.strokes.map((at) => drawing[at]) })
    }
  }
  return { lines, leftOut, reference }
}

/**
 * Recognizes all text lines in `strokes` (normalized page coordinates of a
 * `sourceWidth × sourceHeight` page). Desktop only; throws elsewhere.
 */
export async function recognizeInk(
  strokes: Stroke[],
  language: InkLanguage,
  sourceWidth = 900,
  sourceHeight = 1_273,
  options: InkRecognitionOptions = {},
): Promise<InkRecognitionResult> {
  const started = performance.now()
  const engine = await loadEngine()
  const gate = createRecognitionGate({ isCancelled: options.isCancelled, sliceMs: options.cooperative ? 8 : Infinity })
  const other: InkLanguage = language === 'de' ? 'en' : 'de'
  // Loading a language is shared by every run and finishes even when this run is cancelled (it only yields, never throws).
  const loadGate = createRecognitionGate({ sliceMs: options.cooperative ? 8 : Infinity })
  await ensureLanguage(engine, language, loadGate)
  const mixedLanguages = options.mixedLanguages !== false
  if (mixedLanguages) await ensureLanguage(engine, other, loadGate).catch(() => undefined)
  await gate()
  const personal = (options.personal ?? true) && (personalModelInstalled || Boolean(personalStyle))
  const style = (options.personal ?? true) && personalStyle ? personalStyle : DEFAULT_INK_STYLE
  const usePersonalModel = (options.personal ?? true) && personalModelInstalled
  const threads = options.threads ? Math.max(1, Math.min(4, Math.floor(options.threads))) : effectiveOcrThreadCount(4)
  const formulaModelInstalled = options.formulaModel === true && !options.debug
    && Boolean((await window.fanotes?.formulaRowModel?.({ action: 'state' }).catch(() => null))?.installed)
  let formulaModel = formulaModelInstalled
  const inferCallsBefore = inferCallCount
  const { lines: grouped, leftOut, reference } = await inkLinesToRead(
    strokes, sourceWidth, sourceHeight, gate, options.readEverything ? { words: true, drawing: true } : options.include)
  const penPaths = strokes.filter((stroke) => stroke.points.length).map((stroke) => pagePath(stroke, sourceWidth, sourceHeight))
  const pieced = isPieced(penPaths, penPaths.map((_, at) => at))
  const lines: InkLine[] = []
  let inferenceMs = 0
  let decodeMs = 0
  let cachedLines = 0
  const settingsKey = [engine.manifest.version, language, mixedLanguages ? 'm' : 's', usePersonalModel ? 'p' : 'b', personalEpoch, formulaModel ? 'f' : '', exactWords.de.size, exactWords.en.size, JSON.stringify(style)].join('|')
  let open: { key: string; before: number; corner: [number, number]; freeOfReference: boolean } | null = null
  /** Every box of a line, page share to pixels from its corner (`out`) or back. */
  const movedBoxes = (line: CachedInkLine, [left, top]: [number, number], out: boolean): CachedInkLine => {
    const move = ([x, y, width, height]: [number, number, number, number]): [number, number, number, number] => (out
      ? [x * sourceWidth - left, y * sourceHeight - top, width * sourceWidth, height * sourceHeight]
      : [Math.max(0, (x + left) / sourceWidth), Math.max(0, (y + top) / sourceHeight), width / sourceWidth, height / sourceHeight])
    return { ...line, bbox: move(line.bbox), characters: line.characters.map((character) => ({ ...character, bbox: character.bbox && move(character.bbox) })) }
  }
  const drawnWithoutReference = (packed: Float64Array, image: LineImage | null) => {
    if (!(reference > 0)) return true
    const alone = renderLine(packed, 0, style)
    return image === null || alone === null ? image === alone : image.width === alone.width && image.image.every((value, at) => value === alone.image[at])
  }
  // The reading of a line is final once the loop moved on: keep it for the next conversion of the same ink.
  const remember = () => {
    if (!open || options.debug) { open = null; return }
    if (lines.length <= open.before + 1) {
      let line: CachedInkLine | null = null
      if (lines.length > open.before) {
        const { strokeIndexes: _indexes, ...kept } = lines[open.before]
        void _indexes
        line = movedBoxes(kept, open.corner, true)
      }
      if (lineCache.size >= LINE_CACHE_LIMIT) lineCache.delete(lineCache.keys().next().value as string)
      lineCache.set(open.key, { line, reference, freeOfReference: open.freeOfReference })
    }
    open = null
  }
  let doneLines = 0
  for (const line of grouped) {
    remember()
    await gate()
    options.onProgress?.(doneLines, grouped.length)
    doneLines += 1
    const packed = packStrokes(strokes, line.strokes, sourceWidth, sourceHeight)
    const cacheKey = options.debug ? '' : `${settingsKey}|${inkLineFingerprint(packed)}`
    const cached = cacheKey ? lineCache.get(cacheKey) : undefined
    const sameReference = cached !== undefined && Math.abs(reference - cached.reference) <= REFERENCE_TOLERANCE * cached.reference
    const drawn = sameReference ? null : renderLine(packed, reference, style)
    const freeOfReference = !sameReference && drawnWithoutReference(packed, drawn)
    if (cached && (sameReference || (cached.freeOfReference && freeOfReference))) {
      if (cached.line) lines.push({ ...movedBoxes(cached.line, packedCorner(packed), false), strokeIndexes: line.strokes })
      cachedLines += 1
      continue
    }
    if (cacheKey) open = { key: cacheKey, before: lines.length, corner: packedCorner(packed), freeOfReference }
    // The ink of the line by itself: what stands over, under and raised beside what.
    const inkPaths = line.strokes.map((index) => pagePath(strokes[index], sourceWidth, sourceHeight))
    const inkBoxes = line.strokes.map((index) => pageBox(strokes[index], sourceWidth, sourceHeight))
    const inkMembers = line.strokes.map((_, at) => at)
    const size = digitHeight(inkBoxes, inkMembers)
    /** Letters in the known words of `text`, without the short ones and those the word model made of something else than was `read`. */
    const wordLetters = (text: string, read = text) => inkWords(text).reduce((sum, word) => sum + ([...word].length >= 4 && wordIsKnown(language, word) && sharedLetters(word, read) >= 0.7 ? [...word].length : 0), 0)
    const readAsFormula = async (leastLetters: number) => {
      let [inference, decode] = [0, 0]
      const formula = await readFormula(inkPaths, inkBoxes, inkMembers, size, async (members, raised) => {
        const rowImage = renderLine(packStrokes(strokes, members.map((at) => line.strokes[at]), sourceWidth, sourceHeight), reference, style)
        if (!rowImage) return []
        const inferStarted = performance.now()
        const row = await infer(rowImage, threads, usePersonalModel, !raised, gate, options.background)
        inference += performance.now() - inferStarted
        if (row.classes !== engine.classes) throw new Error('Das Handschriftmodell passt nicht zu seinem Manifest.')
        const decodeStarted = performance.now()
        const placed = rowReading(engine, row.logits, rowImage, reference, style, language, raised)
        decode += performance.now() - decodeStarted
        return placed
      })
      inferenceMs += inference
      decodeMs += decode
      const text = formula?.map((entry) => entry.char).join('') ?? ''
      if (!formula || !text.trim() || wordLetters(text) < leastLetters) return false
      const words = inkWords(text).filter((word) => [...word].length >= 2)
      const seen = formula.filter((entry) => entry.char !== ' ')
      const [left, across] = [line.minX, Math.max(1, line.maxX - line.minX)]
      lines.push({
        text,
        greedyText: text,
        alternatives: [],
        confidence: Math.round((seen.reduce((sum, entry) => sum + entry.confidence, 0) / Math.max(1, seen.length)) * 100),
        bbox: lineBox(line, sourceWidth, sourceHeight),
        strokeIndexes: line.strokes,
        characters: formula.map(({ char, confidence, alternatives, box }) => ({
          char,
          confidence: Math.round(confidence * 100),
          start: box ? Math.max(0, Math.min(1, (box.left - left) / across)) : 0,
          end: box ? Math.max(0, Math.min(1, (box.right - left) / across)) : 0,
          bbox: box ? [box.left / sourceWidth, box.top / sourceHeight, (box.right - box.left) / sourceWidth, (box.bottom - box.top) / sourceHeight] : null,
          alternatives: alternatives.map((alternative) => ({ char: alternative.char, confidence: Math.round(alternative.confidence * 100) })),
        })),
        words: words.length,
        knownWords: words.filter((word) => wordIsKnown(language, word)).length,
        language,
        formula: true,
      })
      return true
    }
    /** Puts the readings of the formula model in the place of the formula just read, part by part, where they fit the ink. */
    const askFormulaModel = async () => {
      if (!formulaModel) {
        // It failed on this page: the reading of this row is not kept, so that the next conversion asks.
        if (formulaModelInstalled) open = null
        return
      }
      const own = lines[lines.length - 1]
      const chars = own.characters
      if (notForModel(own.text)) return
      const heights = chars.flatMap((entry) => (entry.bbox && /[\dbdfhkl]/u.test(entry.char) ? [entry.bbox[3]] : []))
      const tall = heights.length ? median(heights) : 0
      // Where a part ends is known from the boxes of the characters beside the cut; without them the row stays whole.
      const edge = (at: number) => { const box = chars[at]?.bbox; return box ? { left: box[0] * sourceWidth, right: (box[0] + box[2]) * sourceWidth } : null }
      let parts = rowParts(chars.map((entry) => entry.char))
      if (parts.some(({ from, to, read }) => !read && (!edge(from) || !edge(to - 1)))) parts = [{ from: 0, to: chars.length, read: true }]
      const pieces: FormulaChar[][] = []
      let answered = false
      for (const [at, { from, to, read }] of parts.entries()) {
        const mine = chars.slice(from, to).map(({ char, confidence, alternatives, bbox }) => ({
          char, confidence: confidence / 100, alternatives: alternatives.map((entry) => ({ char: entry.char, confidence: entry.confidence / 100 })),
          small: bbox && tall ? bbox[3] < tall * 0.82 : undefined,
          box: bbox && { left: bbox[0] * sourceWidth, top: bbox[1] * sourceHeight, right: (bbox[0] + bbox[2]) * sourceWidth, bottom: (bbox[1] + bbox[3]) * sourceHeight },
        }))
        while (mine[0]?.char === ' ') mine.shift()
        while (mine.at(-1)?.char === ' ') mine.pop()
        const today = mine.map(({ char, confidence, alternatives }) => ({ char, confidence, alternatives }))
        // One or two signs alone (`·2`) are no formula to the model.
        if (!read || (parts.length > 1 && mine.length < 3)) {
          if (today.length) pieces.push(today)
          continue
        }
        const left = at ? edge(from - 1)?.right ?? -Infinity : -Infinity
        const right = at + 1 < parts.length ? edge(to)?.left ?? Infinity : Infinity
        const members = inkMembers.filter((index) => { const middle = (inkBoxes[index].left + inkBoxes[index].right) / 2; return middle > left && middle < right })
        await gate()
        const picture = formulaPicture(members.map((index) => inkPaths[index]))
        const answer = picture && await window.fanotes.recognizeFormulaRow?.({ input: picture, threads }).catch((error: unknown) => {
          console.warn('Das Formelmodell hat eine Zeile nicht gelesen.', error)
          return null
        })
        await gate()
        if (picture && !answer) {
          // The other rows do not wait for it again.
          formulaModel = false
          open = null
          return
        }
        const formula = answer ? formulaChars(answer.tokens) : null
        const fits = formula !== null && !answerFault(formula, mine, inkEvidence(inkPaths, inkBoxes, members, size, mine), at > 0 && parts[at - 1].from > 0)
        if (fits) answered = true
        if (fits || today.length) pieces.push(fits ? likeInk(formula, mine) : today)
      }
      if (!answered) return
      const read = joinedParts(pieces)
      const text = read.map((entry) => entry.char).join('')
      const letters = own.characters.map((entry) => (Array.from(entry.char).length === 1 ? entry.char : ' ')).join('')
      for (const { 0: word, index } of letters.matchAll(/\p{L}{3,}/gu)) {
        const clear = wordIsKnown(language, word) || own.characters.slice(index, index + word.length).every((entry) => entry.confidence >= 70)
        if (clear && !text.toLowerCase().includes(word.toLowerCase())) return
      }
      const words = inkWords(text).filter((word) => [...word].length >= 2)
      const seen = read.filter((entry) => entry.char !== ' ')
      lines[lines.length - 1] = {
        ...own,
        text,
        greedyText: text,
        confidence: Math.round((seen.reduce((sum, entry) => sum + entry.confidence, 0) / seen.length) * 100),
        // The model does not say where on the page a sign stands.
        characters: read.map(({ char, confidence, alternatives }) => ({
          char, confidence: Math.round(confidence * 100), start: 0, end: 0, bbox: null,
          alternatives: alternatives.map((alternative) => ({ char: alternative.char, confidence: Math.round(alternative.confidence * 100) })),
        })),
        words: words.length,
        knownWords: words.filter((word) => wordIsKnown(language, word)).length,
      }
    }
    const tellsSigns = !pieced && !options.debug
    const formulaInk = tellsSigns ? formulaParts(inkPaths, inkBoxes, inkMembers, size).flatMap(partStrokes).length : 0
    const image = drawn
    if (!image) continue
    const inferenceStarted = performance.now()
    const run = await infer(image, threads, usePersonalModel, true, gate, options.background)
    const lineInference = performance.now() - inferenceStarted
    inferenceMs += lineInference
    if (run.classes !== engine.classes) throw new Error('Das Handschriftmodell passt nicht zu seinem Manifest.')
    const decodeStarted = performance.now()
    let decoded = decodeLine(engine, run.logits, language, decoderForLanguage(engine.manifest.decoder, language))
    let lineLanguage = language
    let secondary: InkLineDebug['secondaryLanguage']
    if (
      mixedLanguages
      && engine.languages.has(other)
      && decoded.words >= 1
      && decoded.knownWords / Math.max(1, decoded.words) < 0.5
    ) {
      const alternative = decodeLine(engine, run.logits, other, decoderForLanguage(engine.manifest.decoder, other))
      secondary = { language: other, text: alternative.text, score: alternative.readings[0]?.score ?? Number.NEGATIVE_INFINITY }
      if (
        alternative.knownWords > decoded.knownWords
        && (alternative.readings[0]?.score ?? Number.NEGATIVE_INFINITY) > (decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY) + 0.75
      ) {
        decoded = alternative
        lineLanguage = other
      }
    }
    const lineDecode = performance.now() - decodeStarted
    decodeMs += lineDecode
    // Adds the line's result (character boxes measured on the image the text was read from).
    const pushLine = (
      read: Decoded,
      lineImage: LineImage,
      penWidth: number,
      shear: number,
      scale: number,
      stitchedBoxes: { boxes: Float64Array } | null,
    ) => {
      const spans = new Uint32Array(read.characters.flatMap((character) => [character.startFrame, character.endFrame]))
      const boxes = stitchedBoxes?.boxes ?? inkSpanBoxes(lineImage.packed, reference, penWidth, shear, scale, spans)
      const unstretch = boxUnstretchFor(lineImage)
      lines.push({
        text: read.text,
        greedyText: read.greedyText,
        alternatives: read.readings.slice(1).map((reading) => reading.text).filter((text) => text && text !== read.text),
        confidence: Math.round(read.confidence * 100),
        bbox: lineBox(line, sourceWidth, sourceHeight),
        strokeIndexes: line.strokes,
        characters: read.characters.map((character, index) => {
          const box = boxes.subarray(index * 4, index * 4 + 4)
          return {
            char: character.char,
            confidence: Math.round(character.confidence * 100),
            start: character.startFrame / Math.max(1, read.frames),
            end: character.endFrame / Math.max(1, read.frames),
            bbox: Number.isFinite(box[0])
              ? [(box[0] * unstretch) / sourceWidth, box[1] / sourceHeight, ((box[2] - box[0]) * unstretch) / sourceWidth, (box[3] - box[1]) / sourceHeight]
              : null,
            alternatives: character.alternatives.map((alternative) => ({
              char: alternative.char,
              confidence: Math.round(alternative.confidence * 100),
            })),
          }
        }),
        words: read.words,
        knownWords: read.knownWords,
        language: lineLanguage,
        ...(options.debug ? {
          debug: {
            image: { width: lineImage.width, height: HEIGHT, pixels: lineImage.image.slice() },
            greedyText: read.greedyText,
            readings: read.readings,
            inferenceMs: lineInference,
            decodeMs: lineDecode,
            frames: read.frames,
            secondaryLanguage: secondary,
          },
        } : {}),
      })
    }
    // A formula line (digits, operators, single-letter variables) is read without the language
    // model and the word heuristics: they turn `x = (5 + 3) / 2` into words (`X=Bt 3/2`).
    // Two joined letters can look like a root. The words are read first, and a formula must not cost any of them.
    if (formulaInk && await readAsFormula(wordLetters(decoded.text, decoded.greedyText))) { await askFormulaModel(); continue }
    /** The ink shows an equals sign, and the line has no word. Letters run together (`gtzk` for `(g+2)²`) are none when a second sign speaks for a formula. */
    const signsTellFormula = () => {
      const signs = inkSigns(inkPaths, inkBoxes, inkMembers, size, true)
      const long: string[] = decoded.greedyText.match(/\p{L}{4,}/gu) ?? []
      return signs.some((sign) => sign.char === '=') && (!long.length || (signs.length > 1 && !wordLetters(decoded.text, decoded.greedyText) && !long.some((word) => wordIsKnown(language, word))))
    }
    if (tellsSigns && (inkFormulaReading(decoded.greedyText)
      || signsTellFormula()) && await readAsFormula(0)) { await askFormulaModel(); continue }
    if (inkFormulaReading(decoded.greedyText)) {
      const formulaStarted = performance.now()
      const formula = decodeLine(engine, run.logits, language, { ...decoderForLanguage(engine.manifest.decoder, language), ...FORMULA_DECODER })
      decodeMs += performance.now() - formulaStarted
      const read = raisedExponents(formula, image, reference, style) ?? formula
      if (read.text.trim()) pushLine(collapseSpaces(read), image, style.penWidth, style.extraShear, style.scale, null)
      continue
    }
    // Renders `source` with `variantStyle`, reads it with the model and decodes it in the line's language.
    // Null when the render is empty or the model does not match the manifest.
    const readVariant = async (source: Float64Array, variantStyle: InkStyle) => {
      const variantImage = renderLine(source, reference, variantStyle)
      if (!variantImage) return null
      const inferenceStarted = performance.now()
      const variantRun = await infer(variantImage, threads, usePersonalModel, true, gate)
      inferenceMs += performance.now() - inferenceStarted
      if (variantRun.classes !== engine.classes) return null
      const decodeStarted = performance.now()
      const variantDecoded = decodeLine(engine, variantRun.logits, lineLanguage, decoderForLanguage(engine.manifest.decoder, lineLanguage))
      decodeMs += performance.now() - decodeStarted
      return { image: variantImage, decoded: variantDecoded }
    }
    let activeImage = image
    let activePenWidth = style.penWidth
    let activeScale = style.scale
    let activeShear = style.extraShear
    let activeStretch = style.stretchX
    const baseDecoded = decoded
    const baseText = decoded.text
    const baseScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
    const defaultPen = style.penWidth === DEFAULT_INK_STYLE.penWidth
      && style.extraShear === DEFAULT_INK_STYLE.extraShear
      && style.scale === DEFAULT_INK_STYLE.scale
      && style.stretchX === DEFAULT_INK_STYLE.stretchX
    let spliceBest: {
      score: number
      decoded: Decoded
      image: LineImage
      penWidth: number
      scale: number
      edits: ReturnType<typeof longUnknownWordEdits>
    } | null = null
    if (
      defaultPen
      && exactWords[lineLanguage].size > 0
      // German joins words freely: a long word the list does not know is fine when every letter is clear (`Zeilenabstand`).
      && wordsWithConfidence(decoded.characters).some(({ word, lowest }) => lowest < UNSURE_LONG_WORD && hasLongUnknownWord(word, (part) => wordIsKnown(lineLanguage, part)))
    ) {
      let bestScore = baseScore
      const known = (word: string) => wordIsKnown(lineLanguage, word)
      for (const variant of INK_RETRY_VARIANTS) {
        const retryImage = renderLine(packed, reference, { ...style, penWidth: variant.penWidth, scale: variant.scale })
        if (!retryImage) continue
        const retryInferenceStarted = performance.now()
        const retryRun = await infer(retryImage, threads, usePersonalModel, true, gate)
        inferenceMs += performance.now() - retryInferenceStarted
        if (retryRun.classes !== engine.classes) continue
        const retryDecodeStarted = performance.now()
        const retryDecoded = decodeLine(engine, retryRun.logits, lineLanguage, decoderForLanguage(engine.manifest.decoder, lineLanguage))
        decodeMs += performance.now() - retryDecodeStarted
        const retryScore = retryDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const wordFix = retryScore >= baseScore + WIDTH_RETRY_MARGIN
          && widthReadingKeepsKnownWords(baseText, retryDecoded.text, known)
        const mergeFix = retryScore >= baseScore + MERGE_SCORE_MARGIN
          && widthReadingMergesTwoWords(baseText, retryDecoded.text)
        const narrow = variant.scale === NARROW_SCALE
        const shortFix = narrow
          && retryScore >= baseScore + NARROW_WORD_MARGIN
          && oneUnknownWordBecomesKnown(baseText, retryDecoded.text, known)
        const lineFix = narrow
          && retryScore >= baseScore + NARROW_LINE_MARGIN
          && narrowScaleKeepsKnownWords(baseText, retryDecoded.text, known)
        if ((wordFix || mergeFix || shortFix || lineFix) && retryScore > bestScore) {
          decoded = retryDecoded
          activeImage = retryImage
          activePenWidth = variant.penWidth
          activeScale = variant.scale
          bestScore = retryScore
          continue
        }
        // The narrow scale is taken only as a whole line. Copying one long word out of it
        // can replace a word with a worse one (`Landstatisters` → `Landstatisesse`).
        if (narrow) continue
        if (retryScore < baseScore + SPLICE_SCORE_MARGIN) continue
        const edits = longUnknownWordEdits(baseText, retryDecoded.text, known)
        if (!edits || (spliceBest && retryScore <= spliceBest.score)) continue
        spliceBest = { score: retryScore, decoded: retryDecoded, image: retryImage, penWidth: variant.penWidth, scale: variant.scale, edits }
      }
      const narrowRead = await readVariant(packed, { ...style, penWidth: DEFAULT_INK_STYLE.penWidth, extraShear: 0, scale: 1, stretchX: NARROW_STRETCH })
      if (narrowRead) {
        const narrowImage = narrowRead.image
        const narrowDecoded = narrowRead.decoded
        const narrowScore = narrowDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (
          narrowScore >= baseScore + NARROW_STRETCH_MARGIN
          && narrowScore > bestScore
          && stretchedReadingKeepsKnownWords(baseText, narrowDecoded.text, known)
        ) {
          decoded = narrowDecoded
          activeImage = narrowImage
          activePenWidth = DEFAULT_INK_STYLE.penWidth
          activeScale = 1
          activeShear = 0
          activeStretch = NARROW_STRETCH
          bestScore = narrowScore
        }
      }
    }
    const lowest = lowestConfidence(baseDecoded.characters)
    let stitched: { boxes: Float64Array } | null = null
    if (decoded.text === baseText && spliceBest?.edits) {
      const edited = charactersWithWordEdits(baseDecoded.characters, spliceBest.decoded.characters, spliceBest.edits)
      if (edited) {
        const splicedText = textWithWordEdits(baseText, spliceBest.edits)
        decoded = {
          ...baseDecoded,
          text: splicedText,
          characters: edited.characters,
          confidence: edited.characters.reduce((sum, character) => sum + character.confidence, 0) / Math.max(1, edited.characters.length),
        }
        const spanBoxes = (sourceImage: LineImage, penWidth: number, scale: number, characters: Decoded['characters']) => {
          const spans = new Uint32Array(characters.flatMap((character) => [character.startFrame, character.endFrame]))
          return inkSpanBoxes(sourceImage.packed, reference, penWidth, style.extraShear, scale, spans)
        }
        const baseBoxes = spanBoxes(image, style.penWidth, style.scale, baseDecoded.characters)
        const altBoxes = spanBoxes(spliceBest.image, spliceBest.penWidth, spliceBest.scale, spliceBest.decoded.characters)
        const boxes = new Float64Array(edited.characters.length * 4)
        edited.source.forEach((source, index) => {
          const from = source.alt ? altBoxes : baseBoxes
          boxes.set(from.subarray(source.index * 4, source.index * 4 + 4), index * 4)
        })
        stitched = { boxes }
      }
    }
    if (
      defaultPen
      && lowest < UNSURE_LINE
      && decoded.text === baseText
      && exactWords[lineLanguage].size > 0
    ) {
      const shearRead = await readVariant(packed, { ...style, extraShear: INK_SHEAR_RETRY })
      if (shearRead) {
        const shearImage = shearRead.image
        const shearDecoded = shearRead.decoded
        const shearScore = shearDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const unknown = (text: string) => inkWords(text).filter((word) => !wordIsKnown(lineLanguage, word)).length
        if (
          (shearScore >= baseScore + SHEAR_SCORE_MARGIN && shearReadingRewritesTwoWords(baseText, shearDecoded.text))
          || (shearScore >= baseScore + SHEAR_LINE_MARGIN && unknown(shearDecoded.text) <= unknown(baseText))
        ) {
          decoded = shearDecoded
          activeImage = shearImage
          activeShear = INK_SHEAR_RETRY
          stitched = null
        }
      }
    }
    if (
      defaultPen
      && lowest < UNSURE_WORD
      && decoded.text === baseText
      && exactWords[lineLanguage].size > 0
    ) {
      const grownRead = await readVariant(packed, { ...style, extraShear: 0, scale: LARGER_SCALE })
      if (grownRead) {
        const grownImage = grownRead.image
        const grownDecoded = grownRead.decoded
        const grownScore = grownDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (
          grownScore > baseScore
          && largerScaleGrowsOneWord(baseText, grownDecoded.text, (word) => wordIsKnown(lineLanguage, word))
        ) {
          decoded = grownDecoded
          activeImage = grownImage
          activeScale = LARGER_SCALE
          activeShear = 0
          stitched = null
        }
      }
    }
    if (defaultPen && decoded.text === baseText && hasOneOddLetterGroup(decoded.text)) {
      const groupRead = await readVariant(packed, { ...style, penWidth: DEFAULT_INK_STYLE.penWidth, extraShear: 0, scale: NARROW_SCALE, stretchX: 1 })
      if (groupRead) {
        const groupImage = groupRead.image
        const groupDecoded = groupRead.decoded
        const grouped = tripleLetterFromNarrowGreedy(decoded.text, groupDecoded.greedyText)
        if (grouped) {
          const rewritten = rewriteSameLengthWord(decoded.characters, grouped.index, grouped.to)
          const nextText = textWithWordEdits(decoded.text, [grouped])
          if (rewritten && nextText !== decoded.text) {
            decoded = { ...decoded, text: nextText, characters: rewritten }
            stitched = null
          }
        }
      }
    }
    const firstLetter = [...decoded.text][0]
    if (
      defaultPen
      && firstLetter
      && firstLetter !== firstLetter.toUpperCase()
      && decoded.characters[0].alternatives.some((letter) => letter.char === firstLetter.toUpperCase() && letter.confidence >= MAYBE_CAPITAL)
    ) {
      const capitalRead = await readVariant(packed, { ...style, penWidth: activePenWidth, extraShear: activeShear, scale: NARROW_SCALE })
      if (capitalRead) {
        const capitalImage = capitalRead.image
        const capitalDecoded = capitalRead.decoded
        const capitalScore = capitalDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const currentScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (
          capitalScore >= currentScore + FIRST_LETTER_MARGIN
          && capitalizesOnlyTheFirstLetter(decoded.text, capitalDecoded.text)
        ) {
          decoded = capitalDecoded
          activeImage = capitalImage
          activeScale = NARROW_SCALE
          stitched = null
        }
      }
    }
    if (
      defaultPen
      && hasMixedInteriorCase(decoded.text)
    ) {
      const caseRead = await readVariant(packed, { ...style, penWidth: activePenWidth, extraShear: activeShear, scale: MIXED_CASE_SCALE })
      if (caseRead) {
        const caseImage = caseRead.image
        const caseDecoded = caseRead.decoded
        const caseScore = caseDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const currentScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (caseScore > currentScore && sameLettersAllowingCapsJoin(decoded.text, caseDecoded.text)) {
          decoded = caseDecoded
          activeImage = caseImage
          activeScale = MIXED_CASE_SCALE
          stitched = null
        }
      }
    }
    if (defaultPen && decoded.text.includes('.]')) {
      const bracketRead = await readVariant(packed, {
        ...style,
        penWidth: activePenWidth,
        extraShear: activeShear,
        scale: activeScale,
        stretchX: BRACKET_STRETCH,
      })
      if (bracketRead) {
        const bracketImage = bracketRead.image
        const bracketDecoded = bracketRead.decoded
        const bracketScore = bracketDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const currentScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (
          bracketScore >= currentScore + BRACKET_COMMA_MARGIN
          && replacesBracketPeriodWithComma(decoded.text, bracketDecoded.text)
        ) {
          decoded = bracketDecoded
          activeImage = bracketImage
          activeStretch = BRACKET_STRETCH
          stitched = null
        }
      }
    }
    // One correction step: applies `edit` to the characters and the text, and drops stitched boxes when it changed anything.
    const applyWordEdit = (
      edit: { index: number; from: string; to: string } | null,
      rewrite: typeof rewriteWord,
    ) => {
      if (!edit) return
      const rewritten = rewrite(decoded.characters, edit.index, edit.to)
      const nextText = textWithWordEdits(decoded.text, [edit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        stitched = null
      }
    }
    const adoptCharacters = (characters: Decoded['characters']) => {
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    if (decoded.text !== baseText) {
      const inserted = insertedLetterInOneKnownWord(
        baseText,
        decoded.text,
        baseDecoded.readings,
        (word) => wordIsKnown(lineLanguage, word),
      )
      if (inserted) {
        const rewritten = rewriteWord(decoded.characters, inserted.index, inserted.to)
        const nextText = textWithWordEdits(decoded.text, [inserted])
        if (rewritten && nextText !== decoded.text) {
          decoded = { ...decoded, text: nextText, characters: rewritten }
          stitched = null
        }
      }
    }
    const compoundIndex = capitalCompoundIndex(decoded.text, (word) => wordIsKnown(lineLanguage, word))
    if (compoundIndex !== null) {
      const characters = charactersJoiningWords(decoded.characters, compoundIndex)
      const nextText = characters?.map((character) => character.char).join('')
      if (characters && nextText && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters }
        stitched = null
      }
    }
    const pluralEdit = kraftPluralFromReading(
      decoded.text,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(pluralEdit, rewriteWord)
    const letterEdit = oneLetterInALongUnknownWord(
      decoded.text,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
      decoded.greedyText,
    )
    applyWordEdit(letterEdit, rewriteSameLengthWord)
    for (const index of aToAeIndexes(decoded.characters)) {
      const { before, after } = wordWith(decoded.characters, index, 'ä')
      if (wordIsKnown(lineLanguage, before) && !wordIsKnown(lineLanguage, after)) continue
      const characters = decoded.characters.map((character, characterIndex) => characterIndex === index ? { ...character, char: 'ä' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    for (const index of fToLowerIndexes(decoded.characters)) {
      const characters = decoded.characters.map((character, characterIndex) => characterIndex === index ? { ...character, char: 'f' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    const separatedB = separateFinalBIndexes(decoded.characters)
    if (separatedB.length) {
      const characters = charactersSeparatingFinalB(decoded.characters, separatedB)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    for (const index of dToBIndexes(decoded.characters)) {
      const characters = decoded.characters.map((character, characterIndex) => characterIndex === index ? { ...character, char: 'B' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    for (const index of rToNIndexes(decoded.characters)) {
      if (wordIsKnown(lineLanguage, wordWith(decoded.characters, index, 'n').before)) continue
      const characters = decoded.characters.map((character, characterIndex) => characterIndex === index ? { ...character, char: 'n' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    for (const index of finalLetterApostropheIndexes(decoded.characters)) {
      const characters = decoded.characters.map((character, characterIndex) => characterIndex === index ? { ...character, char: "'" } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    const adverb = capitalizedSentenceAdverb(decoded.text)
    applyWordEdit(adverb, rewriteSameLengthWord)
    const loneCap = capitalizeLoneLowercase(decoded.text)
    applyWordEdit(loneCap, rewriteSameLengthWord)
    const verbSein = lowercaseVerbSein(decoded.text)
    applyWordEdit(verbSein, rewriteSameLengthWord)
    const interior = interiorCapitalNeighbor(decoded.text, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(interior, rewriteSameLengthWord)
    const umlautEdit = umlautAndOneOtherLetter(decoded.text, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(umlautEdit, rewriteSameLengthWord)
    const capitalNoun = capitalizedNounAfterDeterminer(decoded.text, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(capitalNoun, rewriteSameLengthWord)
    const nounEdit = nounAfterAttributiveAdjective(decoded.text, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(nounEdit, rewriteWord)
    const defaultStyle = activePenWidth === DEFAULT_INK_STYLE.penWidth
      && activeShear === 0
      && activeScale === 1
      && activeStretch === 1
    if (defaultPen && defaultStyle) {
      const known = (word: string) => wordIsKnown(lineLanguage, word)
      const runs = inkWords(decoded.text)
        .map((word, index) => ({ word, index }))
        .filter(({ word }) => [...word].length >= 6 && known(word))
      if (runs.length) {
        const spans = new Uint32Array(decoded.characters.flatMap((character) => [character.startFrame, character.endFrame]))
        const wordBoxes = inkSpanBoxes(packed, reference, DEFAULT_INK_STYLE.penWidth, 0, 1, spans)
        for (const run of runs) {
          if ((wordsWithConfidence(decoded.characters)[run.index]?.lowest ?? 0) >= UNSURE_WORD) continue
          const range = wordSpan(decoded.characters, run.index, wordBoxes)
          if (!range) continue
          const cropped = cropPacked(packed, range.minX, range.maxX)
          if (!cropped) continue
          const cropImage = renderLine(cropped, reference, { ...DEFAULT_INK_STYLE })
          if (!cropImage) continue
          const cropInferenceStarted = performance.now()
          const cropRun = await infer(cropImage, threads, usePersonalModel, true, gate)
          inferenceMs += performance.now() - cropInferenceStarted
          if (cropRun.classes !== engine.classes) continue
          const cropDecodeStarted = performance.now()
          const cropDecoded = decodeLine(engine, cropRun.logits, lineLanguage, decoderForLanguage(engine.manifest.decoder, lineLanguage))
          decodeMs += performance.now() - cropDecodeStarted
          const replacement = longerKnownCropWord(run.word, cropDecoded.text, known)
          if (!replacement) continue
          const rewritten = rewriteWord(decoded.characters, run.index, replacement)
          const nextText = textWithWordEdits(decoded.text, [{ index: run.index, from: run.word, to: replacement }])
          if (!rewritten || nextText === decoded.text) continue
          decoded = { ...decoded, text: nextText, characters: rewritten }
          stitched = null
          break
        }
      }
    }
    if (
      defaultPen
      && defaultStyle
      && decoded.characters.length >= 3
      && decoded.characters[0].char === '6'
      && decoded.characters[1].char === '6'
      && decoded.characters[2].char === ' '
      && quotedWordAfterDoubleSix(decoded.text)
      && leadingStrokesAreTicks(packed)
    ) {
      const quote = { ...decoded.characters[0], char: '"', endFrame: decoded.characters[1].endFrame }
      const characters = [quote, ...decoded.characters.slice(3)]
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      stitched = null
    }
    const personalEdits = exactWords[lineLanguage].size
      ? personalNeighborEdits(
        decoded.text,
        personalWords[lineLanguage] ?? [],
        (word) => exactWords[lineLanguage].has(foldInkWord(word)),
      )
      : []
    if (personalEdits.length) {
      const rewritten = personalEdits.reduce<Decoded['characters'] | null>(
        (characters, edit) => characters && rewriteWord(characters, edit.index, edit.to),
        decoded.characters,
      )
      const nextText = textWithWordEdits(decoded.text, personalEdits)
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        stitched = null
      }
    }
    const transposed = transposedTraceWord(decoded.text, decoded.greedyText, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(transposed, rewriteWord)
    const tracedTail = trailingTracedLetter(decoded.text, decoded.greedyText, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(tracedTail, rewriteWord)
    const article = accusativeDer(decoded.text)
    applyWordEdit(article, rewriteSameLengthWord)
    const shortCase = lineLanguage === 'en' ? lowercaseShortBeamWord(decoded.text, decoded.readings) : null
    applyWordEdit(shortCase, rewriteSameLengthWord)
    const initialCase = lowercaseInitialFromBeam(
      decoded.text,
      decoded.readings,
      lineLanguage,
      decoded.characters,
      (word) => exactWords[lineLanguage].has(foldInkWord(word)),
    )
    applyWordEdit(initialCase, rewriteSameLengthWord)
    const laterCase = laterDictionaryCaseFromBeam(
      decoded.text,
      decoded.readings,
      lineLanguage,
      (word) => exactWords[lineLanguage].has(foldInkWord(word)),
    )
    applyWordEdit(laterCase, rewriteSameLengthWord)
    const adverbCase = lowercaseMidSentenceAdverb(decoded.text, decoded.readings, lineLanguage)
    applyWordEdit(adverbCase, rewriteSameLengthWord)
    const pronoun = capitalizeEnglishPronoun(decoded.text, lineLanguage)
    applyWordEdit(pronoun, rewriteSameLengthWord)
    const movedQuote = quoteAfterParenthesis(decoded.characters)
    if (movedQuote) adoptCharacters(movedQuote)
    const clubPeriod = periodBeforeCapitals(decoded.characters, lineLanguage)
    if (clubPeriod) adoptCharacters(clubPeriod)
    const strayParen = strayParenBeforeCapital(decoded.characters)
    if (strayParen) adoptCharacters(strayParen)
    const quoteSpace = spaceBetweenDifferentQuotes(decoded.characters)
    if (quoteSpace) adoptCharacters(quoteSpace)
    const closedBracket = closeBracketAfterLetter(decoded.characters)
    if (closedBracket) adoptCharacters(closedBracket)
    const symbolSpace = spaceBetweenSymbolRuns(decoded.characters)
    if (symbolSpace) adoptCharacters(symbolSpace)
    const tracedBracket = openingBracketFromTrace(decoded.characters, decoded.greedyText)
    if (tracedBracket) adoptCharacters(tracedBracket)
    const tracedComma = tracedFinalComma(decoded.characters, decoded.readings, decoded.greedyText)
    if (tracedComma) adoptCharacters(tracedComma)
    const splitJoin = splitFunctionWordJoin(decoded.characters, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    if (splitJoin) adoptCharacters(splitJoin)
    const repeatedGroup = repeatedLetterGroup(decoded.text)
    applyWordEdit(repeatedGroup, rewriteWord)
    const nearTriple = nearTripleLetterGroup(decoded.text)
    applyWordEdit(nearTriple, rewriteSameLengthWord)
    const loneTriple = loneLetterBesideTriples(decoded.text)
    applyWordEdit(loneTriple, rewriteWord)
    const afterInitial = capitalizeWordAfterInitial(decoded.text)
    applyWordEdit(afterInitial, rewriteSameLengthWord)
    const compoundJoin = dictionaryJoinFromReading(decoded.characters, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    if (compoundJoin) adoptCharacters(compoundJoin)
    const unknownWord = unknownWordFromReading(decoded.text, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(unknownWord, rewriteSameLengthWord)
    const extraLetter = oneLetterFromCloseReading(decoded.characters, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    if (extraLetter) adoptCharacters(extraLetter)
    const shortTrace = shorterTraceBeforePeriod(decoded.text, decoded.greedyText)
    applyWordEdit(shortTrace, rewriteWord)
    const tracedEnding = trailingTraceDeletion(decoded.text, decoded.greedyText, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(tracedEnding, rewriteWord)
    const restoredMit = restoreMitFromTopReading(decoded.characters, decoded.readings)
    if (restoredMit) adoptCharacters(restoredMit)
    const allCaps = restoreAllCapsTraceWord(decoded.text, decoded.greedyText, decoded.readings)
    applyWordEdit(allCaps, rewriteWord)
    const joinedReading = joinReadingWithoutSpace(decoded.characters, decoded.readings)
    if (joinedReading) adoptCharacters(joinedReading)
    const known = (word: string) => wordIsKnown(lineLanguage, word)
    const unknownCompound = inkWords(decoded.text)
      .map((word, index) => ({ word, index }))
      .filter(({ word }) => [...word].length >= 12 && !known(word) && !dictionaryCompound(word, known))
    if (unknownCompound.length === 1) {
      const compounds: string[] = []
      for (const group of isolatedWideGroups(packed)) {
        const compoundImage = renderLine(group, reference, {
          penWidth: COMPOUND_PEN,
          extraShear: COMPOUND_SHEAR,
          scale: COMPOUND_SCALE,
          stretchX: 1,
        })
        if (!compoundImage) continue
        const compoundInferenceStarted = performance.now()
        const compoundRun = await infer(compoundImage, threads, usePersonalModel, true, gate)
        inferenceMs += performance.now() - compoundInferenceStarted
        if (compoundRun.classes !== engine.classes) continue
        const compoundDecodeStarted = performance.now()
        const compoundDecoded = decodeLine(engine, compoundRun.logits, lineLanguage, decoderForLanguage(engine.manifest.decoder, lineLanguage))
        decodeMs += performance.now() - compoundDecodeStarted
        const tokens = inkWords(compoundDecoded.text)
        if (tokens.length === 1 && dictionaryCompound(tokens[0], known)) compounds.push(tokens[0])
      }
      const target = unknownCompound[0]
      if (compounds.length === 1 && compounds[0] !== target.word) {
        const rewritten = rewriteWord(decoded.characters, target.index, compounds[0])
        const nextText = textWithWordEdits(decoded.text, [{ index: target.index, from: target.word, to: compounds[0] }])
        if (rewritten && nextText !== decoded.text) {
          decoded = { ...decoded, text: nextText, characters: rewritten }
          stitched = null
        }
      }
    }
    const tracedUnknown = traceAgreedUnknownWord(
      decoded.text,
      decoded.greedyText,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(tracedUnknown, rewriteSameLengthWord)
    const unlisted = unlistedWordFromReading(decoded.text, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(unlisted, rewriteSameLengthWord)
    const knownEnding = knownEndingFromReading(decoded.text, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(knownEnding, rewriteWord)
    const tracedShort = tracedShorterKnownWord(
      decoded.text,
      decoded.greedyText,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(tracedShort, rewriteWord)
    const tracedUnlisted = tracedUnlistedWord(
      decoded.text,
      decoded.greedyText,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(tracedUnlisted, rewriteWord)
    const knownSuffix = knownSuffixFromReading(decoded.text, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(knownSuffix, rewriteWord)
    const joinedClose = joinedReadingFromClose(decoded.characters, decoded.readings)
    if (joinedClose) adoptCharacters(joinedClose)
    const knownVowel = knownVowelFromReading(
      decoded.text,
      decoded.greedyText,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(knownVowel, rewriteSameLengthWord)
    const camelSplit = camelSplitFromReading(decoded.characters, decoded.greedyText, decoded.readings)
    if (camelSplit) adoptCharacters(camelSplit)
    const shortKnown = shortKnownWordFromReading(decoded.text, decoded.readings, (word) => wordIsKnown(lineLanguage, word))
    applyWordEdit(shortKnown, rewriteWord)
    const beforeStem = functionWordBeforeStem(decoded.text, decoded.readings, lineLanguage)
    applyWordEdit(beforeStem, rewriteSameLengthWord)
    const knownConsonant = knownConsonantFromReading(
      decoded.text,
      decoded.greedyText,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(knownConsonant, rewriteSameLengthWord)
    const splitEnding = splitAndFinalLetterFromReading(
      decoded.characters,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    if (splitEnding) adoptCharacters(splitEnding)
    const greedyDigit = greedyDigitFromTrace(decoded.characters, decoded.greedyText)
    if (greedyDigit) adoptCharacters(greedyDigit)
    const endingDigit = endingAndDigitFromReading(
      decoded.characters,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    if (endingDigit) adoptCharacters(endingDigit)
    const adjectiveNoun = capitalizedNounAfterAdjective(
      decoded.text,
      decoded.readings,
      lineLanguage,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(adjectiveNoun, rewriteSameLengthWord)
    const unlistedEnding = unlistedEndingFromReading(
      decoded.text,
      decoded.greedyText,
      decoded.readings,
      (word) => wordIsKnown(lineLanguage, word),
    )
    applyWordEdit(unlistedEnding, rewriteSameLengthWord)
    const functionTail = greedyFunctionTailJoin(
      decoded.characters,
      decoded.greedyText,
      lineLanguage,
      (word) => wordIsKnown(lineLanguage, word),
    )
    if (functionTail) adoptCharacters(functionTail)
    for (const edit of partialReadingWordEdits(decoded.text, decoded.readings, (word) => wordIsKnown(lineLanguage, word))) {
      const rewritten = rewriteWord(decoded.characters, edit.index, edit.to)
      const nextText = textWithWordEdits(decoded.text, [edit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        stitched = null
      }
    }
    for (const edit of penFiveFromTopReading(decoded.text, decoded.greedyText, decoded.readings, (word) => wordIsKnown(lineLanguage, word))) {
      const rewritten = rewriteSameLengthWord(decoded.characters, edit.index, edit.to)
      const nextText = textWithWordEdits(decoded.text, [edit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        stitched = null
      }
    }
    if (
      activeImage === image
      && /\p{Nd}/u.test(decoded.greedyText)
      && decoded.characters.map((character) => character.char).join('') === decoded.text
    ) {
      const plain = decodeLine(engine, run.logits, lineLanguage, { ...decoderForLanguage(engine.manifest.decoder, lineLanguage), ...FORMULA_DECODER })
      const numbers = restoredNumbers(decoded.characters, plain.characters, (word) => wordIsKnown(lineLanguage, word))
      if (numbers) {
        decoded = { ...decoded, characters: numbers, text: numbers.map((character) => character.char).join('') }
        stitched = null
      }
    }
    if (activeImage === image && personalWords[lineLanguage]?.length) {
      const personalRead = withPersonalWords(engine, decoded, run.logits, run.classes, personalWords[lineLanguage] ?? [], (word) => wordIsKnown(lineLanguage, word))
      if (personalRead) {
        decoded = personalRead
        stitched = null
      }
    }
    if (!decoded.text.trim()) continue
    const signs = inkSigns(inkPaths, inkBoxes, inkMembers, size, false)
    if (tellsSigns && (signs.length || /^.{0,4}[\d)>\]]/u.test(decoded.greedyText)) && decoded.characters.map((character) => character.char).join('') === decoded.text) {
      // Signs that are plain to see in the ink stay, whatever the word model makes of them.
      const plain = settleSigns(rowReading(engine, run.logits, image, reference, style, lineLanguage, false, false), size)
      const spans = new Uint32Array(decoded.characters.flatMap((character) => [character.startFrame, character.endFrame]))
      const found = stitched?.boxes ?? inkSpanBoxes(activeImage.packed, reference, activePenWidth, activeShear, activeScale, spans)
      const unstretch = boxUnstretchFor(activeImage)
      const own = decoded.characters.map((character, index) => ({
        ...character,
        box: Number.isFinite(found[index * 4]) ? { left: found[index * 4] * unstretch, top: found[index * 4 + 1], right: found[index * 4 + 2] * unstretch, bottom: found[index * 4 + 3] } : null,
      }))
      const signed = withInkSigns(own, plain, signs, (word) => wordIsKnown(lineLanguage, word))
      if (signed) {
        const [left, across] = [line.minX, Math.max(1, line.maxX - line.minX)]
        const frame = (x: number) => Math.round(Math.max(0, Math.min(1, (x - left) / across)) * decoded.frames)
        const characters = signed.map((entry) => ({ char: entry.char, confidence: entry.confidence, alternatives: entry.alternatives, startFrame: entry.box ? frame(entry.box.left) : 0, endFrame: entry.box ? frame(entry.box.right) : 0 }))
        const boxes = Float64Array.from(signed.flatMap(({ box }) => (box ? [box.left / unstretch, box.top, box.right / unstretch, box.bottom] : [NaN, NaN, NaN, NaN])))
        decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
        stitched = { boxes }
      }
    }
    pushLine(decoded, activeImage, activePenWidth, activeShear, activeScale, stitched)
  }
  remember()
  settleListNumbers(lines)
  options.onProgress?.(grouped.length, grouped.length)
  const words = lines.reduce((sum, line) => sum + line.words, 0)
  const knownWords = lines.reduce((sum, line) => sum + line.knownWords, 0)
  const characterCount = lines.reduce((sum, line) => sum + line.characters.length, 0)
  return {
    text: lines.map((line) => line.text).join('\n'),
    confidence: characterCount
      ? Math.round(lines.reduce((sum, line) => sum + line.confidence * line.characters.length, 0) / characterCount)
      : 0,
    lines,
    engine: 'fanotes-ink',
    modelVersion: engine.manifest.version,
    personalized: personal,
    wordCount: words,
    knownWordRatio: knownWords / Math.max(1, words),
    leftOut,
    referenceHeight: reference,
    timings: { totalMs: performance.now() - started, inferenceMs, decodeMs, inferCalls: inferCallCount - inferCallsBefore, cachedLines },
  }
}

export type InkLineLoss = { loss: number; frames: number }

/**
 * CTC loss per character of `text` for one already-separated line, rendered with `style`. Used
 * by `fitInkPersonalStyle` to score a writer rendering. All strokes are treated as one line.
 */
export const inkLineTextLoss = async (
  strokes: Stroke[],
  text: string,
  sourceWidth: number,
  sourceHeight: number,
  options: { referenceHeight?: number; style?: InkStyle; personal?: boolean } = {},
): Promise<InkLineLoss | null> => {
  const engine = await loadEngine()
  const packed = packStrokes(strokes, usableStrokeIndexes(strokes), sourceWidth, sourceHeight)
  const image = renderLine(packed, options.referenceHeight ?? 0, options.style ?? DEFAULT_INK_STYLE)
  if (!image) return null
  const run = await infer(image, effectiveOcrThreadCount(4), Boolean(options.personal) && personalModelInstalled, false)
  const labels = encodeInkLabels(engine.alphabet, text)
  if (!labels) return null
  const loss = inkCtcLoss(run.logits, run.classes, labels) / labels.length
  return { loss, frames: run.frames }
}

/** Decodes one line's text with the current language model; used to score personalization. */
export const recognizeInkSingleLine = async (
  strokes: Stroke[],
  language: InkLanguage,
  sourceWidth: number,
  sourceHeight: number,
  options: { referenceHeight?: number; style?: InkStyle; personal?: boolean } = {},
) => {
  const engine = await loadEngine()
  await ensureLanguage(engine, language)
  const packed = packStrokes(strokes, usableStrokeIndexes(strokes), sourceWidth, sourceHeight)
  const image = renderLine(packed, options.referenceHeight ?? 0, options.style ?? DEFAULT_INK_STYLE)
  if (!image) return null
  const run = await infer(image, effectiveOcrThreadCount(4), Boolean(options.personal) && personalModelInstalled)
  const decoded = decodeLine(engine, run.logits, language, decoderForLanguage(engine.manifest.decoder, language))
  const known = (word: string) => wordIsKnown(language, word)
  const finalized = finalizeInkLineText(decoded, known, {
    personal: personalWords[language] ?? [],
    baseKnown: (word) => exactWords[language].has(foldInkWord(word)),
    language,
  })
  return { ...decoded, text: finalized.text, characters: finalized.characters }
}

const encodeInkLabels = (alphabet: string, text: string) => {
  const characters = Array.from(alphabet)
  const out: number[] = []
  for (const character of Array.from(normalizeInkText(text))) {
    const index = characters.indexOf(character)
    if (index < 0) return null
    out.push(index + 1)
  }
  return out.length ? Uint32Array.from(out) : null
}

export const inkRecognitionManifest = async () => (await loadEngine()).manifest

/** Forgets the readings kept for the next conversion of the same ink. */
export const forgetInkReadingsForTests = () => lineCache.clear()

export const resetInkRecognitionForTests = () => {
  enginePromise = null
  personalWords = {}
  personalStyle = null
  personalModelInstalled = false
  spaceClass = 0
  exactWords.de = new Set()
  exactWords.en = new Set()
}
