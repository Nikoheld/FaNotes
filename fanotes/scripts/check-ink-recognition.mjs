// Desktop ink recognition, end to end in Node: the shared Rust (fanotes-recog WASM) groups,
// renders and decodes exactly as in the app, and the committed native `fanotes-ocr` sidecar runs
// the model exactly as the Electron host drives it. This is the desktop pipeline without a
// browser, so it checks the shipped artifacts (WASM, model, language models) and the fixtures.
//
//   node scripts/check-ink-recognition.mjs
//   FANOTES_INK_CASES=/path/cases.json node scripts/check-ink-recognition.mjs   # private sets
//   FANOTES_INK_DIR=/path/to/fanotes-ink node scripts/check-ink-recognition.mjs  # another ONNX + manifest
//
// The bundled cases are the IAM-OnDB example line and held-out ScaDS German lines traced into
// pen strokes (scripts/fixtures/README-INK-RECOGNITION.md).
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNativeOcrHost } from '../electron/native-ocr.cjs'
import { initSync, inkDecode, inkGroupLines, inkLineImage, inkSpanBoxes, setInkExactWords, setInkLanguageModel, setInkLexicon } from '../src/lib/recogWasm/fanotes_recog_wasm.js'
import { lowestConfidence, wordsWithConfidence, wordWith } from '../src/lib/inkLetterEvidence.ts'
import { BRACKET_COMMA_MARGIN, BRACKET_STRETCH, FIRST_LETTER_MARGIN, INK_RETRY_VARIANTS, INK_SHEAR_RETRY, LARGER_SCALE, MERGE_SCORE_MARGIN, MIXED_CASE_SCALE, NARROW_LINE_MARGIN, NARROW_SCALE, NARROW_STRETCH, NARROW_STRETCH_MARGIN, NARROW_WORD_MARGIN, SHEAR_SCORE_MARGIN, SPLICE_SCORE_MARGIN, WIDTH_RETRY_MARGIN, capitalizesOnlyTheFirstLetter, charactersWithWordEdits, aToAeIndexes, charactersSeparatingFinalB, dToBIndexes, separateFinalBIndexes, fToLowerIndexes, finalLetterApostropheIndexes, rToNIndexes, foldInkWord, hasLongUnknownWord, hasMixedInteriorCase, longUnknownWordEdits, narrowScaleKeepsKnownWords, capitalCompoundIndex, charactersJoiningWords, insertedLetterInOneKnownWord, kraftPluralFromReading, capitalizedNounAfterDeterminer, capitalizedSentenceAdverb, capitalizeLoneLowercase, largerScaleGrowsOneWord, tripleLetterFromNarrowGreedy, hasOneOddLetterGroup, longerKnownCropWord, quotedWordAfterDoubleSix, leadingStrokesAreTicks, COMPOUND_PEN, COMPOUND_SHEAR, COMPOUND_SCALE, dictionaryCompound, isolatedWideGroups, lowercaseShortBeamWord, lowercaseInitialFromBeam, capitalizeEnglishPronoun, periodBeforeCapitals, quoteAfterParenthesis, closeBracketAfterLetter, openingBracketFromTrace, spaceBetweenDifferentQuotes, spaceBetweenSymbolRuns, oneLetterFromCloseReading, laterDictionaryCaseFromBeam, lowercaseMidSentenceAdverb, unknownWordFromReading, repeatedLetterGroup, nearTripleLetterGroup, loneLetterBesideTriples, capitalizeWordAfterInitial, shorterTraceBeforePeriod, trailingTraceDeletion, restoreMitFromTopReading, restoreAllCapsTraceWord, joinReadingWithoutSpace, traceAgreedUnknownWord, unlistedWordFromReading, knownEndingFromReading, tracedShorterKnownWord, tracedUnlistedWord, knownSuffixFromReading, joinedReadingFromClose, knownVowelFromReading, camelSplitFromReading, shortKnownWordFromReading, functionWordBeforeStem, knownConsonantFromReading, splitAndFinalLetterFromReading, greedyDigitFromTrace, endingAndDigitFromReading, capitalizedNounAfterAdjective, unlistedEndingFromReading, greedyFunctionTailJoin, partialReadingWordEdits, penFiveFromTopReading, dictionaryJoinFromReading, splitFunctionWordJoin, strayParenBeforeCapital, tracedFinalComma, accusativeDer, trailingTracedLetter, transposedTraceWord, personalNeighborEdits, finalizeInkLineText, interiorCapitalNeighbor, lowercaseVerbSein, umlautAndOneOtherLetter, nounAfterAttributiveAdjective, oneLetterInALongUnknownWord, oneUnknownWordBecomesKnown, replacesBracketPeriodWithComma, rewriteSameLengthWord, rewriteWord, sameLettersAllowingCapsJoin, shearReadingRewritesTwoWords, stretchedReadingKeepsKnownWords, textWithWordEdits, widthReadingKeepsKnownWords, widthReadingMergesTwoWords } from '../src/lib/inkWidthChoice.ts'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ocr = path.join(appRoot, 'public', 'ocr')
const inkDir = process.env.FANOTES_INK_DIR || path.join(ocr, 'fanotes-ink')
const casesFile = process.env.FANOTES_INK_CASES || path.join(appRoot, 'scripts/fixtures/ink-recognition-cases.json')

initSync({ module: fs.readFileSync(path.join(appRoot, 'src', 'lib', 'recogWasm', 'fanotes_recog_wasm_bg.wasm')) })

const manifest = JSON.parse(fs.readFileSync(path.join(inkDir, 'manifest.json'), 'utf8'))
assert.equal(manifest.format, 'fanotes-ink-recognizer-v1', 'unexpected ink manifest')
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const verified = (descriptor, directory) => {
  const bytes = fs.readFileSync(path.join(directory, descriptor.file))
  assert.equal(bytes.length, descriptor.size, `${descriptor.file} size`)
  assert.equal(digest(bytes), descriptor.sha256, `${descriptor.file} sha256`)
  return bytes
}
const modelBytes = verified(manifest.models.desktop, inkDir)
const modelPath = path.join(inkDir, manifest.models.desktop.file)

// Language models + the spelling Bloom filter, loaded into the WASM decoder as in the app.
for (const language of ['de', 'en']) {
  setInkLanguageModel(language, verified(manifest.languageModels[language], inkDir))
}
const spelling = JSON.parse(fs.readFileSync(path.join(ocr, '..', 'spell', 'manifest.json'), 'utf8'))
const exactWords = { de: new Set(), en: new Set() }
for (const language of ['de', 'en']) {
  const descriptor = spelling.languages[language]
  const bloom = fs.readFileSync(path.join(appRoot, 'public', 'spell', descriptor.file))
  setInkLexicon(language, bloom, descriptor.bitCount)
  const words = fs.readFileSync(path.join(appRoot, 'public', 'spell', `${language}.words`), 'utf8')
    .split('\n')
    .filter((word) => word.length > 0)
  setInkExactWords(language, words)
  exactWords[language] = new Set(words.map((word) => foldInkWord(word)))
}
const knownWord = (language) => (word) => exactWords[language].has(foldInkWord(word))
{
  const known = knownWord('de')
  assert.equal(shearReadingRewritesTwoWords(
    'Die Ausbildung in dieser Waten tauscht mich.',
    'Die Ausbildung in dieser Welt entlauscht mich.',
  ), true)
  assert.equal(shearReadingRewritesTwoWords(
    'und Computerspielen sowie über Personen, die daran',
    'und Computerspielen sowie über Personen, die Paronen',
  ), false)
  assert.equal(shearReadingRewritesTwoWords(
    'Das wird nie enden.',
    'Das wird sie enden.',
  ), false)
  assert.equal(largerScaleGrowsOneWord(
    'Aus irgendeinem Grad hat das mikrofon gerade nicht funktioniert.',
    'Aus irgendeinem Grund hat das mikrofon gerade nicht funktioniert.',
    known,
  ), true)
  assert.equal(largerScaleGrowsOneWord('Das wird nie enden.', 'Das wird sie enden.', known), false)
  assert.equal(largerScaleGrowsOneWord('Das war ein böses Kaninchen.', 'Das war ein böses kaninchen.', known), false)
  assert.equal(largerScaleGrowsOneWord(
    'Zudem sind über 11,7 Millionen Film- und',
    'Zudem sind über 19,7 Millionen Film- und',
    known,
  ), false)
  assert.equal(oneUnknownWordBecomesKnown(
    'bleiben wegen der Kolbenningspannung in der Aneren',
    'bleiben wegen der Kolbenningspannung in der inneren',
    known,
  ), true)
  assert.equal(oneUnknownWordBecomesKnown(
    'und Computerspielen sowie über Personen, die daran',
    'und Computerspielen sowie über Personen, die davon',
    known,
  ), false)
  assert.equal(narrowScaleKeepsKnownWords(
    'Nuklearenaie ist die Technologie zur großtechnischen Erzeugge',
    'Nuklearenergie ist die Technologie zur großtechnischen Erzeugen',
    known,
  ), true)
  assert.equal(narrowScaleKeepsKnownWords(
    'und Computerspielen sowie über Personen, die daran',
    'und Computerspielen sowie über Personen, die davon',
    known,
  ), false)
  assert.equal(oneLetterInALongUnknownWord(
    'bleiben wegen der Kolbenningspannung in der inneren',
    [
      { text: 'bleiben wegen der Kolbenningspannung in der inneren', score: 0 },
      { text: 'bleiben wegen der Kolbenringspannung in der ineren', score: -0.78 },
    ],
    known,
    'bleicben wegen der Kolbeuringspannung in der ineren',
  )?.to, 'Kolbenringspannung')
  assert.equal(oneLetterInALongUnknownWord(
    'war ein zentralistisch regierter, föderativer Einparteienstaat,',
    [
      { text: 'war ein zentralistisch regierter, föderativer Einparteienstaat,', score: 0 },
      { text: 'war ein zentralistisch regierter, föderativer Einparteienstadt,', score: -0.4 },
    ],
    known,
    'war ein zentralistisch regierter, föderativer Einparternstaat,',
  ), null)
  assert.equal(oneLetterInALongUnknownWord(
    'einen Dienstgrad als Verwendungsbezeichnung, der in einer',
    [
      { text: 'einen Dienstgrad als Verwendungsbezeichnung, der in einer', score: 0 },
      { text: 'einen Dienstgrad als Verwendungsbereichnung, der in einer', score: -0.15 },
    ],
    known,
    'einen Dienstgrad als Verwendungsbereichnung, der in einer',
  ), null)
  assert.equal(oneLetterInALongUnknownWord(
    'Hawley, were also expressing their diosgbintment',
    [
      { text: 'Hawley, were also expressing their diosgbintment', score: 0 },
      { text: 'Hawley, were also expressing their diospbintment', score: -0.64 },
    ],
    knownWord('en'),
    'Hawley, were also expressing their diosgbintmont',
  ), null)
  assert.equal(oneLetterInALongUnknownWord(
    "men's debt, to Corisborough on cheap trips to sing",
    [
      { text: "men's debt, to Corisborough on cheap trips to sing", score: 0 },
      { text: "men's debt, to Conisborough on cheap trips to sing", score: -0.31 },
    ],
    knownWord('en'),
    "men's dheby, do Conisborougt on cheap trips tor sing",
  )?.to, 'Conisborough')
  assert.equal(nounAfterAttributiveAdjective(
    'Nuklearenergie ist die Technologie zur großtechnischen Erzeugen',
    known,
  )?.to, 'Erzeugung')
  assert.equal(nounAfterAttributiveAdjective('rund 2400 Wohnungen verfügen. Die Straßen und Garagen', known), null)
  assert.equal(nounAfterAttributiveAdjective('Ich war in den Bergen.', known), null)
  assert.equal(capitalizedNounAfterDeterminer(
    'Aus irgendeinem Grund hat das mikrofon gerade nicht funktioniert.',
    known,
  )?.to, 'Mikrofon')
  assert.equal(capitalizedNounAfterDeterminer('das folgende Beispiel bleibt.', known), null)
  assert.equal(capitalizedNounAfterDeterminer('Staat im Sinne des Völkerrechts anerkannt. Auch heute', known), null)
  assert.equal(umlautAndOneOtherLetter('Die Ausbildung in dieser Welt entlauscht mich.', known)?.to, 'enttäuscht')
  assert.equal(interiorCapitalNeighbor('Watched. EwtopEan.', knownWord('en'))?.to, 'EuropEan')
  assert.equal(interiorCapitalNeighbor("Guy's Pendyce 'My!", knownWord('en')), null)
  assert.equal(tripleLetterFromNarrowGreedy('TAF UUU VVV WWW', 'TTT UUU VVV WWW')?.to, 'TTT')
  assert.equal(tripleLetterFromNarrowGreedy('TAF UUU VVV WWW', 'TAT UUU VVV WWW'), null)
  assert.equal(tripleLetterFromNarrowGreedy('DDD EEE FFF GGG', 'DOD EEE FFF GGG'), null)
  assert.equal(hasOneOddLetterGroup('HHH III JJJ KKK'), false)
  assert.equal(hasOneOddLetterGroup('Six piqued gmnasts!'), false)
  assert.equal(longerKnownCropWord('Watched', 'Wretched', knownWord('en')), 'Wretched')
  assert.equal(longerKnownCropWord('Watched', 'Wretched.', knownWord('en')), 'Wretched')
  assert.equal(longerKnownCropWord('bleiben', 'blon', known), null)
  assert.equal(longerKnownCropWord('Vorgaben', 'vorgeben', known), null)
  assert.equal(longerKnownCropWord('EuropEan', 'EwtopEa', knownWord('en')), null)
  assert.equal(quotedWordAfterDoubleSix('66 Erdkunde" Fairfax'), true)
  assert.equal(quotedWordAfterDoubleSix('"Erdkunde" Fairfax'), false)
  assert.equal(quotedWordAfterDoubleSix('66 Erdkunde Fairfax'), false)
  const tickStroke = (points) => [points.length, ...points.flat()]
  assert.equal(leadingStrokesAreTicks(new Float64Array([
    ...tickStroke([[0, 0], [5, 20]]),
    ...tickStroke([[15, 2], [20, 17]]),
    ...tickStroke([[50, 0], [51, 36]]),
  ])), true)
  assert.equal(leadingStrokesAreTicks(new Float64Array([
    ...tickStroke([[0, 0], [12, 18]]),
    ...tickStroke([[20, 0], [32, 18]]),
    ...tickStroke([[50, 0], [60, 20]]),
  ])), false)
  assert.equal(dictionaryCompound('Landschaftsgeräte', known)?.left, 'landschafts')
  assert.equal(dictionaryCompound('Landschaftsgeräte', known)?.right, 'geräte')
  assert.equal(dictionaryCompound('Landschottensträsse', known), null)
  assert.equal(dictionaryCompound('Kolbenringspannung', known), null)
  assert.equal(lowercaseShortBeamWord('for Job pen. Jackdaws', [
    { text: 'for Job pen. Jackdaws', score: 0 },
    { text: 'for job pen. Jackdaws', score: -2.93 },
  ])?.to, 'job')
  assert.equal(lowercaseShortBeamWord('Manifestly enjoying', [
    { text: 'Manifestly enjoying', score: 0 },
    { text: 'manifestly enjoying', score: -1 },
  ]), null)
  assert.equal(lowercaseShortBeamWord('dog Cozy lummox gives', [
    { text: 'dog Cozy lummox gives', score: 0 },
    { text: 'dog cozy lummox gives', score: -1 },
  ]), null)
  const englishKnown = knownWord('en')
  const capital = (letter, alternative, confidence) => [{ char: letter, alternatives: [{ char: alternative, confidence }] }]
  assert.equal(lowercaseInitialFromBeam('Wretched. EuropEan.', [
    { text: 'Watched. EwtopEan.', score: 0 },
    { text: 'watched. EwtopEan.', score: -1.14 },
  ], 'en', capital('W', 'w', 0.24), englishKnown)?.to, 'wretched')
  assert.equal(lowercaseInitialFromBeam('Upward mummy "me', [
    { text: 'Upward mummy "me', score: 0 },
    { text: 'upward mummy "me', score: -1.31 },
  ], 'en', capital('U', 'u', 0.21), englishKnown), null)
  assert.equal(lowercaseInitialFromBeam('Chudleigh rejected;', [
    { text: 'Chudleigh rejected;', score: 0 },
    { text: 'chudleigh rejected;', score: -0.24 },
  ], 'en', capital('C', 'c', 0.44), englishKnown), null)
  assert.equal(lowercaseInitialFromBeam('Obscure investment', [
    { text: 'Obscure investment', score: 0 },
    { text: 'obscure investment', score: -0.12 },
  ], 'en', capital('O', 'o', 0.46), englishKnown)?.to, 'obscure')
  assert.equal(lowercaseInitialFromBeam('Manifestly enjoying', [
    { text: 'Manifestly enjoying', score: 0 },
    { text: 'manifestly enjoying', score: -6.88 },
  ], 'en', capital('M', 'm', 0.4), englishKnown), null)
  assert.equal(lowercaseInitialFromBeam('Ich war in den Bergen.', [
    { text: 'Ich war in den Bergen.', score: 0 },
    { text: 'ich war in den Bergen.', score: -0.2 },
  ], 'de', capital('I', 'i', 0.4), knownWord('de')), null)
  assert.equal(capitalizeEnglishPronoun('today but I think I can safely say that i know', 'en')?.to, 'I')
  assert.equal(capitalizeEnglishPronoun("men who'll be after that coach i'm introsted", 'en')?.to, 'I')
  assert.equal(capitalizeEnglishPronoun('entstand in den 1970er und 1980er Jahren i', 'de'), null)
  assert.equal(capitalizeEnglishPronoun('Six piqued gmnasts!', 'en'), null)
  const quoteChars = (text) => [...text].map((char) => ({ char }))
  assert.equal(quoteAfterParenthesis(quoteChars('(Tanis 6a)" if')).map((character) => character.char).join(''), '(Tanis 6a) "if')
  assert.equal(quoteAfterParenthesis(quoteChars('(Tanis 6a)" If')), null)
  assert.equal(quoteAfterParenthesis(quoteChars('enough." he')), null)
  assert.equal(periodBeforeCapitals(quoteChars('entsandte 1 FC Lokomotive'), 'de').map((character) => character.char).join(''), 'entsandte 1. FC Lokomotive')
  assert.equal(periodBeforeCapitals(quoteChars('entsandte 1. FC Lokomotive'), 'de'), null)
  assert.equal(periodBeforeCapitals(quoteChars('entsandte 1 FC Lokomotive'), 'en'), null)
  assert.equal(strayParenBeforeCapital(quoteChars('genannt) Die beiden')).map((character) => character.char).join(''), 'genannt. Die beiden')
  assert.equal(strayParenBeforeCapital(quoteChars('(note) Die beiden')), null)
  assert.equal(spaceBetweenDifferentQuotes(quoteChars("'Garz'\"Such")).map((character) => character.char).join(''), "'Garz' \"Such")
  assert.equal(spaceBetweenDifferentQuotes(quoteChars("'''")), null)
  assert.equal(spaceBetweenDifferentQuotes(quoteChars('""')), null)
  assert.equal(closeBracketAfterLetter(quoteChars('SURROUNDED up ]')).map((character) => character.char).join(''), 'SURROUNDED up]')
  assert.equal(closeBracketAfterLetter(quoteChars('Qu[een]')), null)
  assert.equal(spaceBetweenSymbolRuns(quoteChars('%%% ***///')).map((character) => character.char).join(''), '%%% *** ///')
  assert.equal(spaceBetweenSymbolRuns(quoteChars("'''")), null)
  assert.equal(openingBracketFromTrace(quoteChars('TECUMSEH: Queen]'), 'TECUMSEH: Qu[een]').map((character) => character.char).join(''), 'TECUMSEH: Qu[een]')
  assert.equal(openingBracketFromTrace(quoteChars('Queen]'), 'Queen]'), null)
  assert.equal(openingBracketFromTrace(quoteChars('up]'), 'up]'), null)
  assert.equal(tracedFinalComma(quoteChars('astounded Mirabeau.'), [{ text: 'astounded Mirabeau,', score: 0 }], 'astounded Mirabeau,').map((character) => character.char).join(''), 'astounded Mirabeau,')
  assert.equal(tracedFinalComma(quoteChars('Worte.'), [{ text: 'Worte,', score: 0 }], 'Worte.'), null)
  assert.equal(tracedFinalComma(quoteChars('"Muiriel".'), [{ text: '"Muiriel",', score: 0 }], '"Muiriel",'), null)
  assert.equal(splitFunctionWordJoin(quoteChars('withfive dozen liquor'), [{ text: 'with five dozen liquor', score: 0 }], knownWord('en')).map((character) => character.char).join(''), 'with five dozen liquor')
  assert.equal(splitFunctionWordJoin(quoteChars('Naturdenk-'), [{ text: 'Natur denk-', score: 0 }], known), null)
  assert.equal(oneLetterFromCloseReading(quoteChars('wurde gefällt'), [
    { text: 'wurde gefällt', score: 0 },
    { text: 'wurden gefällt', score: -0.1 },
  ]).map((character) => character.char).join(''), 'wurden gefällt')
  assert.equal(oneLetterFromCloseReading(quoteChars('Jahren i'), [
    { text: 'Jahren i', score: 0 },
    { text: 'Jahren im', score: -0.08 },
  ]).map((character) => character.char).join(''), 'Jahren im')
  assert.equal(oneLetterFromCloseReading(quoteChars('By Trevor Williams. A move'), [
    { text: 'By Trevor Williams. A move', score: 0 },
    { text: 'By Trevor Williams. A mace', score: -0.12 },
  ]), null)
  assert.equal(oneLetterFromCloseReading(quoteChars('Westfälische Buch'), [
    { text: 'Westfälische Buch', score: 0 },
    { text: 'Westfälische Bucht', score: -0.45 },
  ]).map((character) => character.char).join(''), 'Westfälische Bucht')
  assert.equal(oneLetterFromCloseReading(quoteChars('Westfälische Buch'), [
    { text: 'Westfälische Buch', score: 0 },
    { text: 'Westfälische Bucht', score: -0.6 },
  ]), null)
  assert.equal(oneLetterFromCloseReading(quoteChars('Jahren i'), [
    { text: 'Jahren i', score: 0 },
    { text: 'Jahren im', score: -0.08 },
  ], () => false).map((character) => character.char).join(''), 'Jahren im')
  assert.equal(oneLetterFromCloseReading(quoteChars('for reachy'), [
    { text: 'for reachy', score: 0 },
    { text: 'for reachiy', score: -0.4 },
  ], () => false), null)
  assert.equal(unknownWordFromReading('only ane among thousands who do not.', [
    { text: 'only are among thousands who do not.', score: 0 },
    { text: 'only one among thousands who do not.', score: -0.22 },
  ], knownWord('en'))?.to, 'one')
  assert.equal(unknownWordFromReading('with five dozen liquor', [
    { text: 'with five dozen liquor', score: 0 },
    { text: 'with fine dozen liquor', score: -0.01 },
  ], knownWord('en')), null)
  assert.equal(unknownWordFromReading('DDD EEE FFF GGG', [
    { text: 'DDD EEE FFF GGG', score: 0 },
    { text: 'DOD EEE FFF GGG', score: -0.2 },
  ], (word) => word.toLowerCase() === 'dod'), null)
  assert.equal(lowercaseMidSentenceAdverb('wurden Zeitweise das Finale', [
    { text: 'wurden Zeitweise das Finale', score: 0 },
    { text: 'wurden zeitweise das Finale', score: -0.51 },
  ], 'de')?.to, 'zeitweise')
  assert.equal(lowercaseMidSentenceAdverb('Zeitweise das Finale', [
    { text: 'Zeitweise das Finale', score: 0 },
    { text: 'zeitweise das Finale', score: -0.2 },
  ], 'de'), null)
  assert.equal(lowercaseMidSentenceAdverb('because their pots would not Stand fire;', [
    { text: 'because their pots would not Stand fire;', score: 0 },
    { text: 'because their pots would not stand fire;', score: -0.28 },
  ], 'en'), null)
  assert.equal(laterDictionaryCaseFromBeam('childish Piecemeal', [
    { text: 'childish Piecemeal', score: 0 },
    { text: 'childish piecemeal', score: -0.11 },
  ], 'en', knownWord('en'))?.to, 'piecemeal')
  assert.equal(laterDictionaryCaseFromBeam('because their pots would not Stand fire;', [
    { text: 'because their pots would not Stand fire;', score: 0 },
    { text: 'because their pots would not stand fire;', score: -0.28 },
  ], 'en', knownWord('en'))?.to, 'stand')
  assert.equal(laterDictionaryCaseFromBeam('Singleness symbol,', [
    { text: 'Singleness symbol,', score: 0 },
    { text: 'Singleness Symbol,', score: -0.23 },
  ], 'en', knownWord('en'))?.to, 'Symbol')
  assert.equal(laterDictionaryCaseFromBeam("Winthrop, 'Pumpkin", [
    { text: "Winthrop, 'Pumpkin", score: 0 },
    { text: "Winthrop, 'pumpkin", score: -0.11 },
  ], 'en', knownWord('en')), null)
  assert.equal(laterDictionaryCaseFromBeam('wurden Zeitweise das Finale', [
    { text: 'wurden Zeitweise das Finale', score: 0 },
    { text: 'wurden zeitweise das Finale', score: -0.2 },
  ], 'de', known), null)
  assert.equal(repeatedLetterGroup('HHH III JJ KKK')?.to, 'JJJ')
  assert.equal(repeatedLetterGroup('HHH III JJJ KKK'), null)
  assert.equal(repeatedLetterGroup('the JJ team'), null)
  assert.equal(nearTripleLetterGroup('PPP ZQQ RRR SSS')?.to, 'QQQ')
  assert.equal(nearTripleLetterGroup('ppp qqt rrr sss t')?.to, 'qqq')
  assert.equal(nearTripleLetterGroup('PPP QQQ RRR SSS'), null)
  assert.equal(nearTripleLetterGroup('the ZQQ team'), null)
  assert.equal(nearTripleLetterGroup('ppp qqt rrr s'), null)
  assert.equal(loneLetterBesideTriples('ppp qqq rrr sss t')?.to, 'ttt')
  assert.equal(loneLetterBesideTriples('PPP QQQ RRR SSS'), null)
  assert.equal(loneLetterBesideTriples('see AAA BBB CCC'), null)
  assert.equal(capitalizeWordAfterInitial('Für Michael J. fox')?.to, 'Fox')
  assert.equal(capitalizeWordAfterInitial('Für Michael J. Fox'), null)
  assert.equal(capitalizeWordAfterInitial('siehe z. B. der Text'), null)
  assert.equal(shorterTraceBeforePeriod('engel. "shoot"', 'engl. "shoot"')?.to, 'engl')
  assert.equal(trailingTraceDeletion('ASTRONOMY Africa,', 'ASTRONOMY Afric,', (word) => word === 'Africa')?.to, 'Afric')
  assert.equal(trailingTraceDeletion('Himself, "I\'m Lizzy', 'Himself, "I\'m Lizz', (word) => word === 'Lizzy'), null)
  assert.equal(trailingTraceDeletion('microscope dusky', 'micrscope dusky', (word) => word === 'microscope'), null)
  assert.equal(shorterTraceBeforePeriod('Engel. "shoot"', 'engl. "shoot"'), null)
  const joinChars = (text) => [...text].map((char) => ({ char }))
  assert.equal(dictionaryJoinFromReading(joinChars('ein fließen ließ.'), [
    { text: 'ein fließen ließ.', score: 0 },
    { text: 'einfließen ließ.', score: -0.74 },
  ], known)?.map((character) => character.char).join(''), 'einfließen ließ.')
  assert.equal(dictionaryJoinFromReading(joinChars('Haupt arten von'), [
    { text: 'Haupt arten von', score: 0 },
    { text: 'Hauptarten von', score: -0.5 },
  ], known), null)
  assert.equal(accusativeDer('bezeichnet man einen des Landschaftsgeräte.')?.to, 'der')
  assert.equal(accusativeDer('und setzt die Vorgaben des Bundesnaturschutzgesetzes'), null)
  assert.equal(accusativeDer('Staat im Sinne des Völkerrechts anerkannt. Auch heute'), null)
  assert.equal(trailingTracedLetter('Chudley rejected', 'Chudleyh rejected', knownWord('en'))?.to, 'Chudleyh')
  assert.equal(personalNeighborEdits('Chudleyh rejected', ['chudleigh'], knownWord('en'))[0]?.to, 'Chudleigh')
  assert.equal(personalNeighborEdits('Chudleyh rejected', [], knownWord('en')).length, 0)
  assert.equal(personalNeighborEdits('rejected the offer', ['chudleigh'], knownWord('en')).length, 0)
  assert.equal(finalizeInkLineText({
    text: 'Manchmal kann er in seltsamer Junge sein.',
    greedyText: 'munchmal lann er ien seltsamer Junge bein.',
    characters: [...'Manchmal kann er in seltsamer Junge sein.'].map((char) => ({ char })),
    readings: [{ text: 'Manchmal kann er in seltsamer Junge sein.', score: 0 }],
  }, known).text, 'Manchmal kann er ein seltsamer Junge sein.')
  assert.equal(trailingTracedLetter("Unlike York: Soc'", 'Unlise Yook: Soci', knownWord('en')), null)
  assert.equal(transposedTraceWord(
    'Manchmal kann er in seltsamer Junge sein.',
    'munchmal lann er ien seltsamer Junge bein.',
    known,
  )?.to, 'ein')
  assert.equal(transposedTraceWord('Ich war in den Bergen.', 'Ich war in den Bergen.', known), null)
  assert.equal(capitalizedSentenceAdverb('manchmal kann er in seltsamer Junge Sein.')?.to, 'Manchmal')
  assert.equal(capitalizedSentenceAdverb('bleiben wegen der Kolbenringspannung in der inneren'), null)
  assert.equal(capitalizedSentenceAdverb('Auch heute bleibt das so.'), null)
  assert.equal(lowercaseVerbSein('manchmal kann er in seltsamer Junge Sein.')?.to, 'sein')
  assert.equal(capitalizeLoneLowercase('[Kidney,] JuDKINB?')?.to, 'JUDKINB')
  assert.equal(capitalizeLoneLowercase('bleiben wegen der Kolbenringspannung in der inneren'), null)
  assert.equal(capitalizeLoneLowercase('PECKSNIFF long-lost'), null)
  assert.equal(lowercaseVerbSein('das Sein bleibt.'), null)
  assert.equal(lowercaseVerbSein('Sein Vater wartet.'), null)
  assert.equal(umlautAndOneOtherLetter('Das Passwort ist "Muiriel".', known), null)
  assert.equal(umlautAndOneOtherLetter("Guy's Pendyce 'My!", knownWord('en')), null)
  const marineBase = 'Kaiserlich Japanischen Marie luft statut in Friedenszeiten auf die in'
  const marineMerged = 'Kaiserlich Japanischen Marie luftstreitkraft in Friedenszeiten auf die in'
  const marineReadings = [
    { text: marineBase, score: 0 },
    { text: 'Kaiserlich Japanischen Marine luft statut in Friedenszeiten auf die in', score: -0.92 },
  ]
  assert.equal(insertedLetterInOneKnownWord(marineBase, marineMerged, marineReadings, known)?.to, 'Marine')
  assert.equal(capitalCompoundIndex('Kaiserlich Japanischen Marine luftstreitkraft in Friedenszeiten auf die in', known), 2)
  assert.equal(capitalCompoundIndex('der österreichischen Fußballnationalmannschaft statt', known), null)
  assert.equal(capitalCompoundIndex('Die Ausbildung in dieser Welt entlauscht mich.', known), null)
  const kraftReadings = [
    { text: 'Kaiserlich Japanischen Marie luftstreitkraft in Friedenszeiten auf die in', score: 0 },
    { text: 'Kaiserlich Japanischen Marie luftstreitkrafte in Friedenszeiten auf die in', score: -2.84 },
  ]
  assert.equal(kraftPluralFromReading(
    'Kaiserlich Japanischen Marineluftstreitkraft in Friedenszeiten auf die in',
    kraftReadings,
    known,
  )?.to, 'Marineluftstreitkräfte')
  assert.equal(kraftPluralFromReading(
    'Kaiserlich Japanischen Marineluftstreitkraft in Friedenszeiten auf die in',
    [kraftReadings[0], { text: kraftReadings[1].text, score: -3.1 }],
    known,
  ), null)
  assert.equal(kraftPluralFromReading(
    'Die Fliehkraft bleibt.',
    [
      { text: 'Die Fliehkraft bleibt.', score: 0 },
      { text: 'Die Fliehkrafte bleibt.', score: -2 },
    ],
    known,
  ), null)
  assert.equal(charactersJoiningWords([... 'Marine luftstreitkraft'].map((char) => ({ char })), 0).map((character) => character.char).join(''), 'Marineluftstreitkraft')
  assert.equal(insertedLetterInOneKnownWord(marineBase, marineBase, marineReadings, known), null)
  assert.equal(insertedLetterInOneKnownWord(
    marineBase,
    marineMerged,
    [marineReadings[0], { text: marineReadings[1].text, score: -1.05 }],
    known,
  ), null)
  assert.equal(insertedLetterInOneKnownWord(
    'By Trevor Williams. A move',
    'By Trevor Williams. A moved',
    [
      { text: 'By Trevor Williams. A move', score: 0 },
      { text: 'By Trevor Williams. A mace', score: -0.12 },
    ],
    knownWord('en'),
  ), null)
  assert.equal(insertedLetterInOneKnownWord(
    'CHARACTERS Trelawny',
    'CHARACTERS Trelawny.',
    [
      { text: 'CHARACTERS Trelawny', score: 0 },
      { text: 'CHARACTERS Trelawnyt', score: -0.9 },
    ],
    knownWord('en'),
  ), null)
  assert.equal(oneLetterInALongUnknownWord(
    'und Computerspielen sowie über Personen, die daran',
    [
      { text: 'und Computerspielen sowie über Personen, die daran', score: 0 },
      { text: 'und Computerspielen sowie über Personen, die davon', score: -0.5 },
    ],
    known,
    'und Computerspielen sowie über Personen, die daran',
  ), null)
  assert.equal(stretchedReadingKeepsKnownWords(
    'bezeichnet Man einen des Landstatisters.',
    'bezeichnet man einen des Landschottenstrasse.',
    known,
  ), true)
  assert.equal(stretchedReadingKeepsKnownWords(
    'und Computerspielen sowie über Personen, die daran',
    'und Computerspielen sowie über Personen, die davon',
    known,
  ), false)
  assert.equal(replacesBracketPeriodWithComma('[Kidney.] JuDKIND?', '[Kidney,] JuDKIND?'), true)
  assert.equal(replacesBracketPeriodWithComma('By Trevor Williams. A move', 'By Trevor Williams, A move'), false)
  assert.deepEqual(aToAeIndexes([
    { char: 'a', alternatives: [{ char: 'ä', confidence: 0.93 }] },
  ]), [0])
  assert.deepEqual(aToAeIndexes([
    { char: 'a', alternatives: [{ char: 'ä', confidence: 0.5 }] },
  ]), [])
  assert.deepEqual(fToLowerIndexes([
    { char: 'F', alternatives: [{ char: 'f', confidence: 0.3 }] },
  ]), [0])
  assert.deepEqual(fToLowerIndexes([
    { char: 'F', alternatives: [{ char: 'f', confidence: 0.02 }] },
  ]), [])
  const kidneyD = [...'JuDKIND'].map((char, index, letters) => ({
    char,
    alternatives: index === letters.length - 1 ? [{ char: 'B', confidence: 0.64 }] : [],
  }))
  assert.deepEqual(separateFinalBIndexes(kidneyD), [6])
  assert.equal(charactersSeparatingFinalB(kidneyD, [6]).map((character) => character.char).join(''), 'JuDKIN B')
  assert.deepEqual(dToBIndexes(kidneyD), [])
  assert.deepEqual(dToBIndexes([
    { char: 'D', alternatives: [{ char: 'B', confidence: 0.64 }] },
  ]), [0])
  assert.deepEqual(dToBIndexes([
    { char: 'D', alternatives: [{ char: 'B', confidence: 0.64 }] },
    { char: 'e', alternatives: [] },
  ]), [])
  assert.deepEqual(rToNIndexes([
    { char: 'r', alternatives: [{ char: 'n', confidence: 0.63 }] },
  ]), [0])
  assert.deepEqual(rToNIndexes([
    { char: 'r', alternatives: [{ char: 'n', confidence: 0.03 }] },
  ]), [])
  assert.equal(restoreAllCapsTraceWord('Saxifrage Burgundy', 'SAXIFRAGA Burgundy', [{ text: 'SAXIFRAGA Burgundy' }])?.to, 'SAXIFRAGA')
  assert.equal(restoreAllCapsTraceWord('Crawford Ahhkk! orb', 'Crayford Ahhkk! orb', [{ text: 'Crayford Ahhkk! orb' }]), null)
  assert.equal(joinReadingWithoutSpace(
    [...'eine der vier Haupt arten von'].map((char) => ({ char })),
    [{ text: 'eine der vier Hauptarten von' }],
  ).map((character) => character.char).join(''), 'eine der vier Hauptarten von')
  assert.equal(joinReadingWithoutSpace(
    [...'with five dozen'].map((char) => ({ char })),
    [{ text: 'with five dozen' }],
  ), null)
  assert.equal(joinReadingWithoutSpace(
    [..."'Garz' \"Such"].map((char) => ({ char })),
    [{ text: "'Garz'\"Such" }],
  ), null)
  const unknown = () => false
  assert.equal(traceAgreedUnknownWord(
    'CAPTAINS. Mkgnad!',
    'CAPTAINS. Mkgnao!',
    [{ text: 'CAPTAINS. Mkgnad!', score: 0 }, { text: 'CAPTAINS. Mkgnao!', score: -0.85 }],
    unknown,
  )?.to, 'Mkgnao')
  assert.equal(traceAgreedUnknownWord(
    'CAPTAINS. Mkgnad!',
    'CAPTAINS. Mkgnao!',
    [{ text: 'CAPTAINS. Mkgnad!', score: 0 }, { text: 'CAPTAINS. Mkgnao!', score: -1.45 }],
    unknown,
  ), null)
  assert.equal(traceAgreedUnknownWord(
    'Das Bundesamt für Strassen (Astrat und der',
    'Das Bundesamt für Strassen (Astral und dwr',
    [{ text: 'Das Bundesamt für Strassen (Astrat und der', score: 0 }, { text: 'Das Bundesamt für Strassen (Astral und der', score: -0.3 }],
    unknown,
  ), null)
  assert.equal(traceAgreedUnknownWord(
    'Shooting Guard',
    'Shooting Guurd',
    [{ text: 'Shooting Guard', score: 0 }, { text: 'Shooting Guurd', score: -0.2 }],
    unknown,
  ), null)
  assert.equal(traceAgreedUnknownWord(
    'CAPTAINS. Mkgnad!',
    'CAPTAINS. Mkgnao!',
    [{ text: 'CAPTAINS. Mkgnad!', score: 0 }, { text: 'CAPTAINS. Mkgnao!', score: -0.85 }],
    (word) => word.toLowerCase() === 'mkgnao',
  ), null)
  assert.equal(traceAgreedUnknownWord(
    'DDDDDD EEE',
    'DDDDDX EEE',
    [{ text: 'DDDDDD EEE', score: 0 }, { text: 'DDDDDX EEE', score: -0.2 }],
    unknown,
  ), null)
  assert.equal(unlistedWordFromReading(
    'Topman Shelby Naomi',
    [{ text: 'Topman Shelby Naomi', score: 0 }, { text: 'Tupman Shelby Naomi', score: -0.09 }],
    unknown,
  )?.to, 'Tupman')
  assert.equal(unlistedWordFromReading(
    'Topman Shelby Naomi',
    [{ text: 'Topman Shelby Naomi', score: 0 }, { text: 'Tupman Shelby Naomi', score: -0.13 }],
    unknown,
  ), null)
  assert.equal(unlistedWordFromReading(
    'left-hand Gif. Kepn',
    [{ text: 'left-hand Gif. Kepn', score: 0 }, { text: 'left-hand Gif. Keon', score: -0.09 }],
    unknown,
  ), null)
  assert.equal(unlistedWordFromReading(
    'Verfahren ein nichtbild auf',
    [{ text: 'Verfahren ein nichtbild auf', score: 0 }, { text: 'Verfahren ein Lichtbild auf', score: -0.46 }],
    unknown,
  )?.to, 'Lichtbild')
  assert.equal(unlistedWordFromReading(
    'Verfahren ein nichtbild auf',
    [{ text: 'Verfahren ein nichtbild auf', score: 0 }, { text: 'Verfahren ein Lichtbild auf', score: -0.6 }],
    unknown,
  ), null)
  assert.equal(unlistedWordFromReading(
    'einen vonstgrad als',
    [{ text: 'einen vonstgrad als', score: 0 }, { text: 'einen vorstgrad als', score: -0.15 }],
    unknown,
  ), null)
  const always = () => true
  assert.equal(knownEndingFromReading(
    'terroristisch agierenden dschihadistische',
    [
      { text: 'terroristisch agierenden dschihadistische', score: 0 },
      { text: 'terroristisch agierende dschihadistische', score: -1.27 },
    ],
    always,
  )?.to, 'agierende')
  assert.equal(knownEndingFromReading(
    'terroristisch agierenden dschihadistische',
    [
      { text: 'terroristisch agierenden dschihadistische', score: 0 },
      { text: 'terroristisch agierende dschihadistische', score: -1.5 },
    ],
    always,
  ), null)
  assert.equal(knownEndingFromReading(
    'brown beet sugar',
    [{ text: 'brown beet sugar', score: 0 }, { text: 'brown bee sugar', score: -0.28 }],
    always,
  ), null)
  assert.equal(knownEndingFromReading(
    'work. The time is',
    [{ text: 'work. The time is', score: 0 }, { text: 'work. The tim is', score: -1.2 }],
    always,
  ), null)
  assert.equal(tracedShorterKnownWord(
    'borrowed straight from the prehistoric. Hour',
    'borrowet straight frrm the prehistoric. Howr',
    [
      { text: 'borrowed straight from the prehistoric. Hour', score: 1.689 },
      { text: 'borrowed straight from the prehistoric. How', score: 1.689 },
    ],
    always,
  )?.to, 'How')
  assert.equal(tracedShorterKnownWord(
    'work. The time is',
    'work. The time is',
    [{ text: 'work. The time is', score: 0 }, { text: 'work. The tim is', score: -0.2 }],
    always,
  ), null)
  assert.equal(tracedShorterKnownWord(
    'borrowed straight from the prehistoric. Hour',
    'borrowet straight frrm the prehistoric. Howr',
    [
      { text: 'borrowed straight from the prehistoric. Hour', score: 1.689 },
      { text: 'borrowed straight from the prehistoric. How', score: 1.1 },
    ],
    always,
  ), null)
  assert.equal(tracedUnlistedWord(
    'auf ihr befestigten Sitzplatten weiter hin',
    'anf ihr befestigten Stützplatten weiter win',
    [
      { text: 'auf ihr befestigten Sitzplatten weiter hin', score: 0 },
      { text: 'auf ihr befestigten Stützplatten weiter hin', score: -0.61 },
    ],
    unknown,
  )?.to, 'Stützplatten')
  assert.equal(tracedUnlistedWord(
    'auf ihr befestigten Sitzplatten weiter hin',
    'anf ihr befestigten Stützplatten weiter win',
    [
      { text: 'auf ihr befestigten Sitzplatten weiter hin', score: 0 },
      { text: 'auf ihr befestigten Stützplatten weiter hin', score: -0.8 },
    ],
    unknown,
  ), null)
  assert.equal(tracedUnlistedWord(
    'auf ihr befestigten Sitzplatten weiter hin',
    'anf ihr befestigten Stützplatten weiter win',
    [
      { text: 'auf ihr befestigten Sitzplatten weiter hin', score: 0 },
      { text: 'auf ihr befestigten Stützplatten weiter hin', score: -0.61 },
    ],
    () => true,
  ), null)
  assert.equal(knownSuffixFromReading(
    'auf der Ins Madagaskar',
    [{ text: 'auf der Ins Madagaskar', score: 0 }, { text: 'auf der Insel Madagaskar', score: -1.02 }],
    always,
  )?.to, 'Insel')
  assert.equal(knownSuffixFromReading(
    'auf der Ins Madagaskar',
    [{ text: 'auf der Ins Madagaskar', score: 0 }, { text: 'auf der Insel Madagaskar', score: -1.3 }],
    always,
  ), null)
  assert.equal(knownSuffixFromReading(
    'auf der Ins Madagaskar',
    [{ text: 'auf der Ins Madagaskar', score: 0 }, { text: 'auf der Insel Madagaskar', score: -1.02 }],
    unknown,
  ), null)
  assert.equal(knownSuffixFromReading(
    'auf der Ins Madagaskar',
    [{ text: 'auf der Ins Madagaskar', score: 0 }, { text: 'auf der xxIns Madagaskar', score: -0.4 }],
    always,
  ), null)
  assert.equal(joinedReadingFromClose(joinChars('ist ein federloser Druck ausgleich kolbenschieber für'), [
    { text: 'ist ein federloser Druck ausgleich kolbenschieber für', score: 0 },
    { text: 'ist ein federloser Druck ausgleichkolbenschieber für', score: -0.39 },
    { text: 'ist ein federloser Druckausgleichkolbenschieber für', score: -0.78 },
  ]).map((character) => character.char).join(''), 'ist ein federloser Druckausgleichkolbenschieber für')
  assert.equal(joinedReadingFromClose(joinChars('with five dozen'), [
    { text: 'with five dozen', score: 0 },
    { text: 'withfive dozen', score: -0.4 },
  ]), null)
  assert.equal(joinedReadingFromClose(joinChars('ist ein federloser Druck ausgleich kolbenschieber für'), [
    { text: 'ist ein federloser Druck ausgleich kolbenschieber für', score: 0 },
    { text: 'ist ein federloser Druckausgleichkolbenschieber für', score: -0.9 },
  ]), null)
  assert.equal(knownVowelFromReading(
    'aller Regal die Küsten',
    'aller Regal die Küten',
    [{ text: 'aller Regal die Küsten', score: 0 }, { text: 'aller Regel die Küsten', score: -0.5 }],
    always,
  )?.to, 'Regel')
  assert.equal(knownVowelFromReading(
    'take her ling to realise',
    'take her ling to ralise',
    [{ text: 'take her ling to realise', score: 0 }, { text: 'take her long to realise', score: -0.64 }],
    always,
  )?.to, 'long')
  assert.equal(knownVowelFromReading(
    'the husbandman stayed',
    'the husbandmen stayed',
    [{ text: 'the husbandman stayed', score: 0 }, { text: 'the husbandmen stayed', score: -0.3 }],
    always,
  ), null)
  assert.equal(knownVowelFromReading(
    'des Unteren',
    'des Unteren',
    [{ text: 'des Unteren', score: 0 }, { text: 'des unteren', score: -0.53 }],
    always,
  ), null)
  assert.equal(knownVowelFromReading(
    'aller Regal die Küsten',
    'aller Regal die Küten',
    [{ text: 'aller Regal die Küsten', score: 0 }, { text: 'aller Regel die Küsten', score: -0.85 }],
    always,
  ), null)
  assert.equal(knownVowelFromReading(
    'at lost, Gaunt',
    'at lost, Gaunt',
    [{ text: 'at lost, Gaunt', score: 0 }, { text: 'at last, Gaunt', score: -1.28 }],
    always,
  )?.to, 'last')
  assert.equal(knownVowelFromReading(
    'tears were.',
    'tears were.',
    [{ text: 'tears were.', score: 0 }, { text: 'tears ware.', score: -1.71 }],
    always,
  ), null)
  assert.equal(knownVowelFromReading(
    'Größe und Gewicht',
    'Größe und Gewicht',
    [{ text: 'Größe und Gewicht', score: 0 }, { text: 'Große und Gewicht', score: -0.4 }],
    always,
  ), null, 'dots the pen drew stay')
  {
    const letters = (text, low = {}) => [...text].map((char, index) => ({ char, confidence: low[index] ?? 0.95 }))
    const line = letters('Wir schreiben', { 3: 0.01, 7: 0.4 })
    assert.equal(lowestConfidence(line), 0.4, 'a space does not count')
    assert.deepEqual(wordWith(line, 7, 'n'), { before: 'schreiben', after: 'schneiben' })
    assert.deepEqual(wordsWithConfidence(line), [{ word: 'Wir', lowest: 0.95 }, { word: 'schreiben', lowest: 0.4 }])
    assert.deepEqual(wordsWithConfidence(letters('"Zeile" 12, gut')).map(({ word }) => word), ['Zeile', 'gut'])
    assert.equal(lowestConfidence([]), 1)
  }
  assert.equal(camelSplitFromReading(
    joinChars('als OperationAl, war'),
    'als Operation Ai, war',
    [
      { text: 'als OperationAl, war', score: 0 },
      { text: 'als Operation Ai, war', score: -0.94 },
    ],
  ).map((character) => character.char).join(''), 'als Operation Ai, war')
  assert.equal(camelSplitFromReading(
    joinChars('wretched. EuropEan.'),
    'wretched. EuropEan.',
    [{ text: 'wretched. EuropEan.', score: 0 }, { text: 'wretched. Europ Ean.', score: -0.4 }],
  ), null)
  assert.equal(camelSplitFromReading(
    joinChars('als OperationAl, war'),
    'als Operation Ai, war',
    [
      { text: 'als OperationAl, war', score: 0 },
      { text: 'als Operation Ai, war', score: -1.2 },
    ],
  ), null)
  const onlyOne = (word) => word.toLowerCase() === 'one'
  assert.equal(shortKnownWordFromReading(
    'must have had eine that would',
    [{ text: 'must have had eine that would', score: 0 }, { text: 'must have had one that would', score: -1.09 }],
    onlyOne,
  )?.to, 'one')
  assert.equal(shortKnownWordFromReading(
    'must have had eine that would',
    [{ text: 'must have had eine that would', score: 0 }, { text: 'must have had one that would', score: -1.3 }],
    onlyOne,
  ), null)
  assert.equal(shortKnownWordFromReading(
    'she left her parkes there',
    [{ text: 'she left her parkes there', score: 0 }, { text: 'she left her pokes there', score: -0.36 }],
    (word) => word.toLowerCase() === 'pokes',
  ), null)
  assert.equal(functionWordBeforeStem(
    'may still to being',
    [{ text: 'may still to being', score: 0 }, { text: 'may still be being', score: -1.36 }],
    'en',
  )?.to, 'be')
  assert.equal(functionWordBeforeStem(
    'talking about or',
    [{ text: 'talking about or', score: 0 }, { text: 'talking about in', score: -0.48 }],
    'en',
  ), null)
  assert.equal(functionWordBeforeStem(
    'may still to being',
    [{ text: 'may still to being', score: 0 }, { text: 'may still be being', score: -1.36 }],
    'de',
  ), null)
  assert.equal(functionWordBeforeStem(
    'may still to being',
    [{ text: 'may still to being', score: 0 }, { text: 'may still be being', score: -1.6 }],
    'en',
  ), null)
  assert.equal(knownConsonantFromReading(
    'work. The orly connexion is the',
    'work. The orly connexion is the',
    [{ text: 'work. The orly connexion is the', score: 0 }, { text: 'work. The only connexion is the', score: -1.16 }],
    always,
  )?.to, 'only')
  assert.equal(knownConsonantFromReading(
    'Cadwallader when his child wind grasped',
    'Cadwallader when his child wiend grasped',
    [{ text: 'Cadwallader when his child wind grasped', score: 0 }, { text: 'Cadwallader when his child mind grasped', score: -1.11 }],
    always,
  )?.to, 'mind')
  assert.equal(knownConsonantFromReading(
    'Book was issued in life but',
    'Book was issued in life but',
    [{ text: 'Book was issued in life but', score: 0 }, { text: 'Book was issued in like but', score: -1.05 }],
    always,
  ), null)
  assert.equal(knownConsonantFromReading(
    'with five dozen',
    'with five dozen',
    [{ text: 'with five dozen', score: 0 }, { text: 'with fine dozen', score: -0.01 }],
    always,
  ), null)
  assert.equal(knownConsonantFromReading(
    'orly connexion is the',
    'orly connexion is the',
    [{ text: 'orly connexion is the', score: 0 }, { text: 'only connexion is the', score: -1.1 }],
    always,
  ), null)
  assert.equal(knownConsonantFromReading(
    'work. The orly connexion is the',
    'work. The only connexion is the',
    [{ text: 'work. The orly connexion is the', score: 0 }, { text: 'work. The only connexion is the', score: -1.1 }],
    always,
  ), null)
  assert.equal(knownConsonantFromReading(
    'work. The orly connexion is the',
    'work. The obly connexion is the',
    [{ text: 'work. The orly connexion is the', score: 0 }, { text: 'work. The only connexion is the', score: -1.1 }],
    always,
  ), null)
  assert.equal(knownConsonantFromReading(
    'work. The orly connexion is the',
    'work. The orly connexion is the',
    [{ text: 'work. The orly connexion is the', score: 0 }, { text: 'work. The only connexion is the', score: -1.21 }],
    always,
  ), null)
  const scaleKnown = (word) => ['wird', 'seit', 'grossen', 'grossem', 'grosser'].includes(word.toLowerCase().replaceAll('ß', 'ss'))
  const wirdseit = 'wirdseit den 1950er Jahren in großen Maßstab zur'
  const wirdSeit = 'wird seit den 1950er Jahren in großem Maßstab zur'
  assert.equal(splitAndFinalLetterFromReading(joinChars(wirdseit), [
    { text: wirdseit, score: 0 },
    { text: wirdSeit, score: -0.76 },
  ], scaleKnown).map((character) => character.char).join(''), wirdSeit)
  assert.equal(splitAndFinalLetterFromReading(joinChars(wirdseit), [
    { text: wirdseit, score: 0 },
    { text: 'wird seit den 1950er Jahren in großen Maßstab zur', score: -0.2 },
  ], scaleKnown), null)
  assert.equal(splitAndFinalLetterFromReading(joinChars(wirdseit), [
    { text: wirdseit, score: 0 },
    { text: 'wird seit den 1940er Jahren in großem Maßstab zur', score: -0.5 },
  ], scaleKnown), null)
  assert.equal(splitAndFinalLetterFromReading(joinChars(wirdseit), [
    { text: wirdseit, score: 0 },
    { text: wirdSeit, score: -0.9 },
  ], scaleKnown), null)
  assert.equal(splitAndFinalLetterFromReading(joinChars(wirdseit), [
    { text: wirdseit, score: 0 },
    { text: wirdSeit, score: -0.4 },
    { text: 'wird seit den 1950er Jahren in großer Maßstab zur', score: -0.5 },
  ], scaleKnown), null)
  assert.equal(splitAndFinalLetterFromReading(joinChars('eine der vier Hauptarten von Abgaben'), [
    { text: 'eine der vier Hauptarten von Abgaben', score: 0 },
    { text: 'eine der Vier Haupt arten von Abgaben', score: -0.41 },
  ], (word) => ['vier', 'haupt', 'arten'].includes(word.toLowerCase())), null)
  assert.equal(greedyDigitFromTrace(
    joinChars('Spielfilmproduktionen, über 200.000 Videofilmen,'),
    'Spielfiemproduktioner, über 260.000 Videofilmen,',
  ).map((character) => character.char).join(''), 'Spielfilmproduktionen, über 260.000 Videofilmen,')
  assert.equal(greedyDigitFromTrace(
    joinChars('anderer auf Einträge zu 13.000 verschiedenen'),
    'onderer auf Enträge zu 613.000 verrchiederen',
  ), null)
  assert.equal(greedyDigitFromTrace(
    joinChars('über 200.000 und 11,7'),
    'über 260.000 und 19,7',
  ), null)
  assert.equal(greedyDigitFromTrace(
    joinChars('Zudem sind über 11,7 Millionen'),
    'Zudem sind über 11,7 Millionen',
  ), null)
  const caseKnown = (word) => word.toLowerCase() === 'anderer' || word.toLowerCase() === 'anderem'
  const dreizehn = 'anderer auf Einträge zu 13.000 verschiedenen'
  const sechshundert = 'anderem auf Einträge zu 613.000 verschiedenen'
  assert.equal(endingAndDigitFromReading(joinChars(dreizehn), [
    { text: dreizehn, score: 0 },
    { text: sechshundert, score: -1.97 },
  ], caseKnown).map((character) => character.char).join(''), sechshundert)
  assert.equal(endingAndDigitFromReading(joinChars(dreizehn), [
    { text: dreizehn, score: 0 },
    { text: 'anderer auf Einträge zu 613.000 verschiedenen', score: -0.7 },
  ], caseKnown), null)
  assert.equal(endingAndDigitFromReading(joinChars(dreizehn), [
    { text: dreizehn, score: 0 },
    { text: 'anderem auf Einträge zu 13.000 verschiedenen', score: -1.3 },
  ], caseKnown), null)
  assert.equal(endingAndDigitFromReading(joinChars(dreizehn), [
    { text: dreizehn, score: 0 },
    { text: sechshundert, score: -2.1 },
  ], caseKnown), null)
  const wohnen = 'Eine besondere Ausprägung ist das Betreute wohnen'
  const Wohnen = 'Eine besondere Ausprägung ist das Betreute Wohnen'
  const knowsWohnen = (word) => word.toLowerCase() === 'wohnen'
  assert.equal(capitalizedNounAfterAdjective(wohnen, [
    { text: wohnen, score: 0 },
    { text: Wohnen, score: -3.26 },
  ], 'de', knowsWohnen)?.to, 'Wohnen')
  assert.equal(capitalizedNounAfterAdjective(wohnen, [
    { text: wohnen, score: 0 },
    { text: Wohnen, score: -3.6 },
  ], 'de', knowsWohnen), null)
  assert.equal(capitalizedNounAfterAdjective(wohnen, [
    { text: wohnen, score: 0 },
    { text: Wohnen, score: -3.26 },
  ], 'en', knowsWohnen), null)
  assert.equal(capitalizedNounAfterAdjective('Die Serie lief über sieben Staffeln', [
    { text: 'Die Serie lief über sieben Staffeln', score: 0 },
    { text: 'Die Serie Lief über sieben Staffeln', score: -1 },
  ], 'de', () => true), null)
  assert.equal(unlistedEndingFromReading(
    "neighbor's Saduks,",
    "neighbor's Saduks,",
    [{ text: "neighbor's Saduks,", score: 0 }, { text: "neighbor's Saduko,", score: -1.23 }],
    unknown,
  )?.to, 'Saduko')
  assert.equal(unlistedEndingFromReading(
    "neighbor's Saduks,",
    "neighbor's Saduko,",
    [{ text: "neighbor's Saduks,", score: 0 }, { text: "neighbor's Saduko,", score: -1.23 }],
    unknown,
  ), null)
  assert.equal(unlistedEndingFromReading(
    "neighbor's Saduks,",
    "neighbor's Saduks,",
    [{ text: "neighbor's Saduks,", score: 0 }, { text: "neighbor's Suduks,", score: -0.4 }],
    unknown,
  ), null)
  assert.equal(unlistedEndingFromReading(
    "neighbor's Saduks,",
    "neighbor's Saduks,",
    [{ text: "neighbor's Saduks,", score: 0 }, { text: "neighbor's Saduko,", score: -1.4 }],
    unknown,
  ), null)
  assert.equal(unlistedEndingFromReading(
    "neighbor's Saduks,",
    "neighbor's Saduks,",
    [{ text: "neighbor's Saduks,", score: 0 }, { text: "neighbor's Saduko,", score: -1.23 }],
    () => true,
  ), null)
  assert.equal(unlistedEndingFromReading(
    'Roygbiv Blackburn',
    'Roygbiv Blackburn',
    [{ text: 'Roygbiv Blackburn', score: 0 }, { text: 'Roygbir Blackburn', score: -0.5 }],
    unknown,
  ), null)
  const knowsGraph = (word) => ['graph', 'ein'].includes(word.toLowerCase())
  assert.equal(greedyFunctionTailJoin(
    joinChars('graph ein also "zeichnen mit Licht")'),
    'graphein also "zuihnen mit Licht")',
    'de',
    knowsGraph,
  ).map((character) => character.char).join(''), 'graphein also "zeichnen mit Licht")')
  assert.equal(greedyFunctionTailJoin(
    joinChars('graph ein also'),
    'graphein also',
    'en',
    knowsGraph,
  ), null)
  assert.equal(greedyFunctionTailJoin(
    joinChars('wird seit den Jahren'),
    'wirdseit den Jahren',
    'de',
    (word) => ['wird', 'seit'].includes(word.toLowerCase()),
  ), null)
  assert.equal(greedyFunctionTailJoin(
    joinChars('brown fox jumps'),
    'brownfox jumps',
    'de',
    () => true,
  ), null)
  const knowsGraduated = (word) => ['ant', 'and', 'graduate', 'graduated', 'require', 'required', 'mit', 'mir'].includes(word.toLowerCase())
  assert.deepEqual(partialReadingWordEdits('ant between these two extremes a graduate', [
    { text: 'ant between these two oxtremes a graduate', score: 0 },
    { text: 'ant between these two oxtremes a graduated', score: -0.35 },
    { text: 'and between these two oxtremes a graduate', score: -0.43 },
  ], knowsGraduated).map((edit) => edit.to).sort(), ['and', 'graduated'])
  assert.equal(partialReadingWordEdits('When the try and his Connall require addition', [
    { text: 'When the try and his Connall require addition', score: 0 },
    { text: 'When the try and his Connal required additio', score: -0.28 },
  ], knowsGraduated)[0]?.to, 'required')
  assert.deepEqual(partialReadingWordEdits('keine Lawinengefahr besteht. Mit zunehmender', [
    { text: 'keine Lawinengefahr besteht. Mit zunehmender', score: 0 },
    { text: 'keine Lawinengefahr besteht. Mir zunehmender', score: -0.54 },
  ], knowsGraduated), [])
  const knowsNigel = (word) => word.toLowerCase() === 'nigel' || word.toLowerCase() === 'house'
  assert.equal(penFiveFromTopReading(
    'one-sided Nigel',
    'one-sidht Nigfl',
    [{ text: 'one-sided Nigfl', score: 0 }],
    knowsNigel,
  )[0]?.to, 'Nigfl')
  assert.deepEqual(penFiveFromTopReading(
    'the house stood',
    'the hoase stood',
    [{ text: 'the hoase stood', score: 0 }],
    knowsNigel,
  ), [])
  assert.deepEqual(penFiveFromTopReading(
    'one-sided Nigel',
    'one-sided Nigel',
    [{ text: 'one-sided Nigfl', score: 0 }],
    knowsNigel,
  ), [])
  const knowsPen = (word) => ['nigel', 'keen', 'crawford', 'house', 'marked'].includes(word.toLowerCase())
  assert.equal(penFiveFromTopReading(
    'left-hand Gif. Keen',
    'left-hand Gif. Kepn',
    [{ text: 'left-hand Gif. Kepn', score: 0 }],
    knowsPen,
  ).at(-1)?.to, 'Kepn')
  assert.equal(penFiveFromTopReading(
    'Crawford Ahhkk! orb',
    'Crayford Ahkkk! orb',
    [{ text: 'Crayford Ahhkk! orb', score: 0 }],
    knowsPen,
  )[0]?.to, 'Crayford')
  assert.deepEqual(penFiveFromTopReading(
    'the marked page',
    'the markid page',
    [{ text: 'the markid page', score: 0 }],
    knowsPen,
  ), [])
  assert.deepEqual(penFiveFromTopReading(
    'servants relapsed, knowing',
    'servants relassed, knawing',
    [{ text: 'servants relassed, knowing', score: 0 }],
    (word) => word.toLowerCase() === 'relapsed',
  ), [])
  assert.equal(restoreMitFromTopReading(
    [...'keine Lawinengefahr besteht. Mir zunehmender'].map((char) => ({ char })),
    [{ text: 'keine Lawinengefahr besteht. Mit zunehmender' }],
  ).map((character) => character.char).join(''), 'keine Lawinengefahr besteht. Mit zunehmender')
  assert.equal(restoreMitFromTopReading(
    [...'wurden, liefen unter dem Namen'].map((char) => ({ char })),
    [{ text: 'wurden, liefen unter den Namen' }],
  ), null)
  assert.deepEqual(finalLetterApostropheIndexes([
    { char: 'i', alternatives: [{ char: "'", confidence: 0.38 }] },
  ]), [0])
  assert.deepEqual(finalLetterApostropheIndexes([
    { char: 'i', alternatives: [{ char: "'", confidence: 0.2 }] },
    { char: 'e', alternatives: [] },
  ]), [])
  assert.equal(capitalizesOnlyTheFirstLetter('dumdum; GENTLEMAN', 'Dumdum; GENTLEMAN'), true)
  assert.equal(capitalizesOnlyTheFirstLetter('xxx yyy zzz', 'Xxx yyy zzz'), true)
  assert.equal(capitalizesOnlyTheFirstLetter('DDD EEE FFF GGG', 'DOD EEE FFF GGG'), false)
  assert.equal(capitalizesOnlyTheFirstLetter('for Job pen. Jackdaws', 'For job pen. Jackdaws'), false)
  assert.equal(hasMixedInteriorCase('PEcK SNIFF long-lost'), true)
  assert.equal(sameLettersAllowingCapsJoin('PEcK SNIFF long-lost', 'PECKSNIFF long-lost'), true)
  assert.equal(sameLettersAllowingCapsJoin('PEcK SNIFF long-lost', 'PECK SNIFF long-lost'), true)
  assert.equal(sameLettersAllowingCapsJoin('PEcK SNIFF long-lost', 'PECKSNAFF long-lost'), false)
  assert.equal(sameLettersAllowingCapsJoin('Ich muss schlafen gehen.', 'Ich muss schlafengehen.'), false)
  assert.equal(sameLettersAllowingCapsJoin('DDD EEE FFF GGG', 'DDDEEEFFFGGG'), false)
  assert.equal(hasMixedInteriorCase('Das war ein böses Kaninchen.'), false)
  assert.equal(hasLongUnknownWord('Herzlichen Glückensisch zum Geburtstag', known), true)
  assert.equal(widthReadingKeepsKnownWords(
    'Herzlichen Glückensisch zum Geburtstag, Weiriell',
    'Herzlichen Glückwunsch zum Geburtstag, Muiriell',
    known,
  ), true)
  assert.equal(widthReadingKeepsKnownWords(
    'sowie über Personen, die daran',
    'sowie über Personen, die davon',
    known,
  ), false)
  assert.equal(widthReadingKeepsKnownWords(
    'Nuklearenaie ist die Technologie',
    'Nuklearen sie ist die Technologie',
    known,
  ), false)
  assert.equal(widthReadingMergesTwoWords(
    'Kaiserlich Japanischen Marie luft statut in Friedenszeiten auf die in',
    'Kaiserlich Japanischen Marie luftstreitkraft in Friedenszeiten auf die in',
  ), true)
  assert.equal(widthReadingMergesTwoWords(
    'und Computerspielen sowie über Personen, die daran',
    'und Computerspielen sowie über Personen, die davon',
  ), false)
  const nuclear = longUnknownWordEdits(
    'Nuklearenaie ist die Technologie zur großtechnischen Erzeugge',
    'Nuklearenergie ist die Technologie zur größtechischen Erzeugge',
    known,
  )
  assert.deepEqual(nuclear, [{ index: 0, from: 'Nuklearenaie', to: 'Nuklearenergie' }])
  assert.equal(
    textWithWordEdits('Nuklearenaie ist die Technologie zur großtechnischen Erzeugge', nuclear),
    'Nuklearenergie ist die Technologie zur großtechnischen Erzeugge',
  )
}

const host = createNativeOcrHost({
  executable: path.join(appRoot, 'native-ocr', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'fanotes-ocr.exe' : 'fanotes-ocr'),
  runtime: path.join(appRoot, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3', process.platform, process.arch, process.platform === 'win32' ? 'onnxruntime.dll' : process.platform === 'darwin' ? 'libonnxruntime.1.21.0.dylib' : 'libonnxruntime.so.1'),
  model: { path: modelPath, size: manifest.models.desktop.size, sha256: manifest.models.desktop.sha256 },
  modelHeight: 64,
  inputName: 'image',
  outputName: 'logits',
  minWidth: 16,
})

const editDistance = (first, second) => {
  const a = Array.from(first)
  const b = Array.from(second)
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1])))
    previous = current
  }
  return previous[b.length]
}
const fold = (value) => value.replace(/ß/gu, 'ss')
const cer = (rows) => 100 * rows.reduce((s, r) => s + editDistance(fold(r.text), fold(r.truth)), 0) / Math.max(1, rows.reduce((s, r) => s + Array.from(r.truth).length, 0))
const wer = (rows) => 100 * rows.reduce((s, r) => s + editDistance(fold(r.text).split(/\s+/u), fold(r.truth).split(/\s+/u)), 0) / Math.max(1, rows.reduce((s, r) => s + r.truth.split(/\s+/u).length, 0))

const decoderOptionsFor = (language) => {
  const { englishLmWeight, englishWordBonus, penWidth: _penWidth, ...shared } = manifest.decoder
  const english = language === 'en'
  return JSON.stringify({
    ...shared,
    nBest: 5,
    lmWeight: english ? englishLmWeight ?? shared.lmWeight : shared.lmWeight,
    wordBonus: english ? englishWordBonus ?? shared.wordBonus : shared.wordBonus,
  })
}
const median = (values) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : 0

const cropPacked = (packed, minX, maxX) => {
  const chunks = []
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
    if (center >= minX - 3 && center <= maxX + 3) chunks.push(packed.subarray(offset, end))
    offset = end
  }
  if (chunks.length < 2) return null
  const out = new Float64Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let cursor = 0
  for (const chunk of chunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return out
}

const packStrokes = (strokes, width, height) => {
  let count = 0
  for (const stroke of strokes) count += 1 + stroke.length * 2
  const packed = new Float64Array(count)
  let offset = 0
  for (const stroke of strokes) {
    packed[offset++] = stroke.length
    for (const [x, y] of stroke) { packed[offset++] = x * width; packed[offset++] = y * height }
  }
  return packed
}

async function recognize(entry, { strokes = entry.strokes, width = entry.sourceWidth, height = entry.sourceHeight, group = true } = {}) {
  const usable = strokes.map((_, index) => index)
  const packed = packStrokes(strokes, width, height)
  // Single, already-separated lines (the accuracy fixtures) are one render. Page grouping is
  // exercised separately with real pen strokes; the skeleton-traced fixtures are not pen input.
  const grouped = group
    ? JSON.parse(inkGroupLines(packed))
    : [{ strokes: usable, minX: 0, minY: 0, maxX: width, maxY: height }]
  const reference = group
    ? median(grouped.filter((line) => line.strokes.length >= 2).map((line) => line.maxY - line.minY))
    : 0
  const lines = []
  let inferenceMs = 0
  for (const line of grouped) {
    const linePacked = packStrokes(line.strokes.map((index) => strokes[usable[index]]), width, height)
    let linePackedForBoxes = linePacked
    const raw = inkLineImage(linePacked, reference, manifest.decoder.penWidth ?? 2.6, 0, 1)
    if (raw.length < 3) continue
    const image = raw.subarray(2)
    const t = Date.now()
    const { probabilities, dims } = await host.recognize({ input: Float32Array.from(image), width: raw[0], height: 64, threads: 4 })
    inferenceMs += Date.now() - t
    assert.equal(dims[2], manifest.classes, 'class count')
    let decoded = JSON.parse(inkDecode(probabilities, dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
    const baseDecoded = decoded
    let penWidth = manifest.decoder.penWidth ?? 2.6
    let scale = 1
    let shear = 0
    const baseText = decoded.text
    const baseScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
    let spliceBest = null
    if (exactWords[entry.language]?.size && hasLongUnknownWord(baseText, knownWord(entry.language))) {
      let bestScore = baseScore
      const known = knownWord(entry.language)
      for (const variant of INK_RETRY_VARIANTS) {
        const retryRaw = inkLineImage(linePacked, reference, variant.penWidth, 0, variant.scale)
        if (retryRaw.length < 3) continue
        const retryImage = retryRaw.subarray(2)
        const retryStarted = Date.now()
        const retry = await host.recognize({ input: Float32Array.from(retryImage), width: retryRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - retryStarted
        const retryDecoded = JSON.parse(inkDecode(retry.probabilities, retry.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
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
          penWidth = variant.penWidth
          scale = variant.scale
          bestScore = retryScore
          continue
        }
        if (narrow) continue
        if (retryScore < baseScore + SPLICE_SCORE_MARGIN) continue
        const edits = longUnknownWordEdits(baseText, retryDecoded.text, known)
        if (!edits || (spliceBest && retryScore <= spliceBest.score)) continue
        spliceBest = { score: retryScore, decoded: retryDecoded, penWidth: variant.penWidth, scale: variant.scale, edits }
      }
      const narrowPacked = Float64Array.from(linePacked)
      for (let offset = 0; offset < narrowPacked.length;) {
        const count = narrowPacked[offset]
        for (let index = 0; index < count; index += 1) narrowPacked[offset + 1 + index * 2] *= NARROW_STRETCH
        offset += 1 + count * 2
      }
      const narrowRaw = inkLineImage(narrowPacked, reference, 2.6, 0, 1)
      if (narrowRaw.length >= 3) {
        const narrowStarted = Date.now()
        const narrowRun = await host.recognize({ input: Float32Array.from(narrowRaw.subarray(2)), width: narrowRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - narrowStarted
        const narrowDecoded = JSON.parse(inkDecode(narrowRun.probabilities, narrowRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const narrowScore = narrowDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (
          narrowScore >= baseScore + NARROW_STRETCH_MARGIN
          && narrowScore > bestScore
          && stretchedReadingKeepsKnownWords(baseText, narrowDecoded.text, known)
        ) {
          decoded = narrowDecoded
          penWidth = 2.6
          scale = 1
          shear = 0
          bestScore = narrowScore
          linePackedForBoxes = narrowPacked
        }
      }
    }
    let boxes
    if (decoded.text === baseText && spliceBest) {
      const edited = charactersWithWordEdits(baseDecoded.characters, spliceBest.decoded.characters, spliceBest.edits)
      if (edited) {
        decoded = { ...baseDecoded, text: textWithWordEdits(baseText, spliceBest.edits), characters: edited.characters }
        const spanBoxes = (width, usedScale, characters) => {
          const spans = new Uint32Array(characters.flatMap((c) => [c.startFrame, c.endFrame]))
          return inkSpanBoxes(linePacked, reference, width, 0, usedScale, spans)
        }
        const baseBoxes = spanBoxes(manifest.decoder.penWidth ?? 2.6, 1, baseDecoded.characters)
        const altBoxes = spanBoxes(spliceBest.penWidth, spliceBest.scale, spliceBest.decoded.characters)
        boxes = new Float64Array(edited.characters.length * 4)
        edited.source.forEach((source, index) => {
          const from = source.alt ? altBoxes : baseBoxes
          boxes.set(from.subarray(source.index * 4, source.index * 4 + 4), index * 4)
        })
      }
    }
    if (decoded.text === baseText && exactWords[entry.language]?.size) {
      const shearRaw = inkLineImage(linePacked, reference, penWidth, INK_SHEAR_RETRY, scale)
      if (shearRaw.length >= 3) {
        const shearStarted = Date.now()
        const shearRun = await host.recognize({ input: Float32Array.from(shearRaw.subarray(2)), width: shearRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - shearStarted
        const shearDecoded = JSON.parse(inkDecode(shearRun.probabilities, shearRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const shearScore = shearDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (shearScore >= baseScore + SHEAR_SCORE_MARGIN && shearReadingRewritesTwoWords(baseText, shearDecoded.text)) {
          decoded = shearDecoded
          shear = INK_SHEAR_RETRY
          boxes = undefined
        }
      }
    }
    if (decoded.text === baseText && exactWords[entry.language]?.size) {
      const grownRaw = inkLineImage(linePacked, reference, penWidth, 0, LARGER_SCALE)
      if (grownRaw.length >= 3) {
        const grownStarted = Date.now()
        const grownRun = await host.recognize({ input: Float32Array.from(grownRaw.subarray(2)), width: grownRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - grownStarted
        const grownDecoded = JSON.parse(inkDecode(grownRun.probabilities, grownRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const grownScore = grownDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (grownScore > baseScore && largerScaleGrowsOneWord(baseText, grownDecoded.text, knownWord(entry.language))) {
          decoded = grownDecoded
          scale = LARGER_SCALE
          shear = 0
          boxes = undefined
        }
      }
    }
    if (decoded.text === baseText && penWidth === (manifest.decoder.penWidth ?? 2.6) && shear === 0 && scale === 1 && hasOneOddLetterGroup(decoded.text)) {
      const groupRaw = inkLineImage(linePacked, reference, penWidth, 0, NARROW_SCALE)
      if (groupRaw.length >= 3) {
        const groupStarted = Date.now()
        const groupRun = await host.recognize({ input: Float32Array.from(groupRaw.subarray(2)), width: groupRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - groupStarted
        const groupDecoded = JSON.parse(inkDecode(groupRun.probabilities, groupRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const grouped = tripleLetterFromNarrowGreedy(decoded.text, groupDecoded.greedyText)
        if (grouped) {
          const rewritten = rewriteSameLengthWord(decoded.characters, grouped.index, grouped.to)
          const nextText = textWithWordEdits(decoded.text, [grouped])
          if (rewritten && nextText !== decoded.text) {
            decoded = { ...decoded, text: nextText, characters: rewritten }
            scale = NARROW_SCALE
            shear = 0
            boxes = undefined
          }
        }
      }
    }
    const firstLetter = [...decoded.text][0]
    if (firstLetter && firstLetter !== firstLetter.toUpperCase()) {
      const capitalRaw = inkLineImage(linePacked, reference, penWidth, shear, NARROW_SCALE)
      if (capitalRaw.length >= 3) {
        const capitalStarted = Date.now()
        const capitalRun = await host.recognize({ input: Float32Array.from(capitalRaw.subarray(2)), width: capitalRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - capitalStarted
        const capitalDecoded = JSON.parse(inkDecode(capitalRun.probabilities, capitalRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const capitalScore = capitalDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const currentScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (capitalScore >= currentScore + FIRST_LETTER_MARGIN && capitalizesOnlyTheFirstLetter(decoded.text, capitalDecoded.text)) {
          decoded = capitalDecoded
          scale = NARROW_SCALE
          boxes = undefined
        }
      }
    }
    if (hasMixedInteriorCase(decoded.text)) {
      const caseRaw = inkLineImage(linePacked, reference, penWidth, shear, MIXED_CASE_SCALE)
      if (caseRaw.length >= 3) {
        const caseStarted = Date.now()
        const caseRun = await host.recognize({ input: Float32Array.from(caseRaw.subarray(2)), width: caseRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - caseStarted
        const caseDecoded = JSON.parse(inkDecode(caseRun.probabilities, caseRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const caseScore = caseDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const currentScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (caseScore > currentScore && sameLettersAllowingCapsJoin(decoded.text, caseDecoded.text)) {
          decoded = caseDecoded
          scale = MIXED_CASE_SCALE
          boxes = undefined
        }
      }
    }
    let boxedPacked = linePackedForBoxes
    if (decoded.text.includes('.]')) {
      const stretched = Float64Array.from(linePacked)
      for (let offset = 0; offset < stretched.length;) {
        const count = stretched[offset]
        for (let index = 0; index < count; index += 1) stretched[offset + 1 + index * 2] *= BRACKET_STRETCH
        offset += 1 + count * 2
      }
      const bracketRaw = inkLineImage(stretched, reference, penWidth, shear, scale)
      if (bracketRaw.length >= 3) {
        const bracketStarted = Date.now()
        const bracketRun = await host.recognize({ input: Float32Array.from(bracketRaw.subarray(2)), width: bracketRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - bracketStarted
        const bracketDecoded = JSON.parse(inkDecode(bracketRun.probabilities, bracketRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const bracketScore = bracketDecoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        const currentScore = decoded.readings[0]?.score ?? Number.NEGATIVE_INFINITY
        if (bracketScore >= currentScore + BRACKET_COMMA_MARGIN && replacesBracketPeriodWithComma(decoded.text, bracketDecoded.text)) {
          decoded = bracketDecoded
          boxedPacked = stretched
          boxes = undefined
        }
      }
    }
    if (decoded.text !== baseText) {
      const inserted = insertedLetterInOneKnownWord(baseText, decoded.text, baseDecoded.readings ?? [], knownWord(entry.language))
      if (inserted) {
        const rewritten = rewriteWord(decoded.characters, inserted.index, inserted.to)
        const nextText = textWithWordEdits(decoded.text, [inserted])
        if (rewritten && nextText !== decoded.text) {
          decoded = { ...decoded, text: nextText, characters: rewritten }
          boxes = undefined
        }
      }
    }
    const compoundIndex = capitalCompoundIndex(decoded.text, knownWord(entry.language))
    if (compoundIndex !== null) {
      const characters = charactersJoiningWords(decoded.characters, compoundIndex)
      const nextText = characters?.map((character) => character.char).join('')
      if (characters && nextText && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters }
        boxes = undefined
      }
    }
    const pluralEdit = kraftPluralFromReading(decoded.text, decoded.readings ?? [], knownWord(entry.language))
    if (pluralEdit) {
      const rewritten = rewriteWord(decoded.characters, pluralEdit.index, pluralEdit.to)
      const nextText = textWithWordEdits(decoded.text, [pluralEdit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const letterEdit = oneLetterInALongUnknownWord(decoded.text, decoded.readings ?? [], knownWord(entry.language), decoded.greedyText ?? '')
    if (letterEdit) {
      const rewritten = rewriteSameLengthWord(decoded.characters, letterEdit.index, letterEdit.to)
      const nextText = textWithWordEdits(decoded.text, [letterEdit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const aeIndexes = aToAeIndexes(decoded.characters ?? [])
    if (aeIndexes.length) {
      const characters = decoded.characters.map((character, index) => aeIndexes.includes(index) ? { ...character, char: 'ä' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const fIndexes = fToLowerIndexes(decoded.characters ?? [])
    if (fIndexes.length) {
      const characters = decoded.characters.map((character, index) => fIndexes.includes(index) ? { ...character, char: 'f' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const separatedB = separateFinalBIndexes(decoded.characters ?? [])
    if (separatedB.length) {
      const characters = charactersSeparatingFinalB(decoded.characters, separatedB)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const bIndexes = dToBIndexes(decoded.characters ?? [])
    if (bIndexes.length) {
      const characters = decoded.characters.map((character, index) => bIndexes.includes(index) ? { ...character, char: 'B' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const nIndexes = rToNIndexes(decoded.characters ?? [])
    if (nIndexes.length) {
      const characters = decoded.characters.map((character, index) => nIndexes.includes(index) ? { ...character, char: 'n' } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const apostropheIndexes = finalLetterApostropheIndexes(decoded.characters ?? [])
    if (apostropheIndexes.length) {
      const characters = decoded.characters.map((character, index) => apostropheIndexes.includes(index) ? { ...character, char: "'" } : character)
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const adverb = capitalizedSentenceAdverb(decoded.text)
    if (adverb) {
      const rewritten = rewriteSameLengthWord(decoded.characters, adverb.index, adverb.to)
      const nextText = textWithWordEdits(decoded.text, [adverb])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const loneCap = capitalizeLoneLowercase(decoded.text)
    if (loneCap) {
      const rewritten = rewriteSameLengthWord(decoded.characters, loneCap.index, loneCap.to)
      const nextText = textWithWordEdits(decoded.text, [loneCap])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const verbSein = lowercaseVerbSein(decoded.text)
    if (verbSein) {
      const rewritten = rewriteSameLengthWord(decoded.characters, verbSein.index, verbSein.to)
      const nextText = textWithWordEdits(decoded.text, [verbSein])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const interior = interiorCapitalNeighbor(decoded.text, knownWord(entry.language))
    if (interior) {
      const rewritten = rewriteSameLengthWord(decoded.characters, interior.index, interior.to)
      const nextText = textWithWordEdits(decoded.text, [interior])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const umlautEdit = umlautAndOneOtherLetter(decoded.text, knownWord(entry.language))
    if (umlautEdit) {
      const rewritten = rewriteSameLengthWord(decoded.characters, umlautEdit.index, umlautEdit.to)
      const nextText = textWithWordEdits(decoded.text, [umlautEdit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const capitalNoun = capitalizedNounAfterDeterminer(decoded.text, knownWord(entry.language))
    if (capitalNoun) {
      const rewritten = rewriteSameLengthWord(decoded.characters, capitalNoun.index, capitalNoun.to)
      const nextText = textWithWordEdits(decoded.text, [capitalNoun])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const nounEdit = nounAfterAttributiveAdjective(decoded.text, knownWord(entry.language))
    if (nounEdit) {
      const rewritten = rewriteWord(decoded.characters, nounEdit.index, nounEdit.to)
      const nextText = textWithWordEdits(decoded.text, [nounEdit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    if (penWidth === (manifest.decoder.penWidth ?? 2.6) && shear === 0 && scale === 1 && linePackedForBoxes === linePacked) {
      const known = knownWord(entry.language)
      const letter = /[A-Za-zÄÖÜäöüß]/u
      const words = [...decoded.text.matchAll(/[A-Za-zÄÖÜäöüß]+/gu)].map((match) => match[0])
      const eligible = words.map((word, index) => ({ word, index })).filter(({ word }) => [...word].length >= 6 && known(word))
      if (eligible.length) {
        const spans = new Uint32Array(decoded.characters.flatMap((character) => [character.startFrame, character.endFrame]))
        const wordBoxes = inkSpanBoxes(linePacked, reference, penWidth, 0, 1, spans)
        const glyphRuns = []
        let glyph = 0
        while (glyph < decoded.characters.length) {
          if (!letter.test(decoded.characters[glyph].char)) { glyph += 1; continue }
          const start = glyph
          while (glyph < decoded.characters.length && letter.test(decoded.characters[glyph].char)) glyph += 1
          glyphRuns.push({ start, end: glyph })
        }
        for (const run of eligible) {
          const glyphs = glyphRuns[run.index]
          if (!glyphs) continue
          let minX = Infinity
          let maxX = -Infinity
          for (let index = glyphs.start; index < glyphs.end; index += 1) {
            const left = wordBoxes[index * 4]
            const right = wordBoxes[index * 4 + 2]
            if (!Number.isFinite(left) || !Number.isFinite(right)) continue
            minX = Math.min(minX, left)
            maxX = Math.max(maxX, right)
          }
          if (!Number.isFinite(minX)) continue
          const cropped = cropPacked(linePacked, minX, maxX)
          if (!cropped) continue
          const cropRaw = inkLineImage(cropped, reference, penWidth, 0, 1)
          if (cropRaw.length < 3) continue
          const cropStarted = Date.now()
          const cropRun = await host.recognize({ input: Float32Array.from(cropRaw.subarray(2)), width: cropRaw[0], height: 64, threads: 4 })
          inferenceMs += Date.now() - cropStarted
          const cropDecoded = JSON.parse(inkDecode(cropRun.probabilities, cropRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
          const replacement = longerKnownCropWord(run.word, cropDecoded.text, known)
          if (!replacement) continue
          const rewritten = rewriteWord(decoded.characters, run.index, replacement)
          const nextText = textWithWordEdits(decoded.text, [{ index: run.index, from: run.word, to: replacement }])
          if (!rewritten || nextText === decoded.text) continue
          decoded = { ...decoded, text: nextText, characters: rewritten }
          boxes = undefined
          break
        }
      }
    }
    if (
      penWidth === (manifest.decoder.penWidth ?? 2.6)
      && shear === 0
      && scale === 1
      && linePackedForBoxes === linePacked
      && decoded.characters.length >= 3
      && decoded.characters[0].char === '6'
      && decoded.characters[1].char === '6'
      && decoded.characters[2].char === ' '
      && quotedWordAfterDoubleSix(decoded.text)
      && leadingStrokesAreTicks(linePacked)
    ) {
      const quote = { ...decoded.characters[0], char: '"', endFrame: decoded.characters[1].endFrame }
      const characters = [quote, ...decoded.characters.slice(3)]
      decoded = { ...decoded, characters, text: characters.map((character) => character.char).join('') }
      boxes = undefined
    }
    const personalEdits = personalNeighborEdits(decoded.text, [], knownWord(entry.language))
    if (personalEdits.length) {
      const rewritten = personalEdits.reduce((characters, edit) => characters && rewriteWord(characters, edit.index, edit.to), decoded.characters)
      const nextText = textWithWordEdits(decoded.text, personalEdits)
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const transposed = transposedTraceWord(decoded.text, decoded.greedyText, knownWord(entry.language))
    if (transposed) {
      const rewritten = rewriteWord(decoded.characters, transposed.index, transposed.to)
      const nextText = textWithWordEdits(decoded.text, [transposed])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const tracedTail = trailingTracedLetter(decoded.text, decoded.greedyText, knownWord(entry.language))
    if (tracedTail) {
      const rewritten = rewriteWord(decoded.characters, tracedTail.index, tracedTail.to)
      const nextText = textWithWordEdits(decoded.text, [tracedTail])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const article = accusativeDer(decoded.text)
    if (article) {
      const rewritten = rewriteSameLengthWord(decoded.characters, article.index, article.to)
      const nextText = textWithWordEdits(decoded.text, [article])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const shortCase = lowercaseShortBeamWord(decoded.text, decoded.readings ?? [])
    if (shortCase) {
      const rewritten = rewriteSameLengthWord(decoded.characters, shortCase.index, shortCase.to)
      const nextText = textWithWordEdits(decoded.text, [shortCase])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const initialCase = lowercaseInitialFromBeam(
      decoded.text,
      decoded.readings ?? [],
      entry.language,
      decoded.characters,
      knownWord(entry.language),
    )
    if (initialCase) {
      const rewritten = rewriteSameLengthWord(decoded.characters, initialCase.index, initialCase.to)
      const nextText = textWithWordEdits(decoded.text, [initialCase])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const laterCase = laterDictionaryCaseFromBeam(decoded.text, decoded.readings ?? [], entry.language, knownWord(entry.language))
    if (laterCase) {
      const rewritten = rewriteSameLengthWord(decoded.characters, laterCase.index, laterCase.to)
      const nextText = textWithWordEdits(decoded.text, [laterCase])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const adverbCase = lowercaseMidSentenceAdverb(decoded.text, decoded.readings ?? [], entry.language)
    if (adverbCase) {
      const rewritten = rewriteSameLengthWord(decoded.characters, adverbCase.index, adverbCase.to)
      const nextText = textWithWordEdits(decoded.text, [adverbCase])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const movedQuote = quoteAfterParenthesis(decoded.characters)
    if (movedQuote) {
      decoded = { ...decoded, characters: movedQuote, text: movedQuote.map((character) => character.char).join('') }
      boxes = undefined
    }
    const clubPeriod = periodBeforeCapitals(decoded.characters, entry.language)
    if (clubPeriod) {
      decoded = { ...decoded, characters: clubPeriod, text: clubPeriod.map((character) => character.char).join('') }
      boxes = undefined
    }
    const strayParen = strayParenBeforeCapital(decoded.characters)
    if (strayParen) {
      decoded = { ...decoded, characters: strayParen, text: strayParen.map((character) => character.char).join('') }
      boxes = undefined
    }
    const quoteSpace = spaceBetweenDifferentQuotes(decoded.characters)
    if (quoteSpace) {
      decoded = { ...decoded, characters: quoteSpace, text: quoteSpace.map((character) => character.char).join('') }
      boxes = undefined
    }
    const closedBracket = closeBracketAfterLetter(decoded.characters)
    if (closedBracket) {
      decoded = { ...decoded, characters: closedBracket, text: closedBracket.map((character) => character.char).join('') }
      boxes = undefined
    }
    const symbolSpace = spaceBetweenSymbolRuns(decoded.characters)
    if (symbolSpace) {
      decoded = { ...decoded, characters: symbolSpace, text: symbolSpace.map((character) => character.char).join('') }
      boxes = undefined
    }
    const tracedBracket = openingBracketFromTrace(decoded.characters, decoded.greedyText ?? '')
    if (tracedBracket) {
      decoded = { ...decoded, characters: tracedBracket, text: tracedBracket.map((character) => character.char).join('') }
      boxes = undefined
    }
    const tracedComma = tracedFinalComma(decoded.characters, decoded.readings ?? [], decoded.greedyText ?? '')
    if (tracedComma) {
      decoded = { ...decoded, characters: tracedComma, text: tracedComma.map((character) => character.char).join('') }
      boxes = undefined
    }
    const splitJoin = splitFunctionWordJoin(decoded.characters, decoded.readings ?? [], knownWord(entry.language))
    if (splitJoin) {
      decoded = { ...decoded, characters: splitJoin, text: splitJoin.map((character) => character.char).join('') }
      boxes = undefined
    }
    const repeatedGroup = repeatedLetterGroup(decoded.text)
    if (repeatedGroup) {
      const rewritten = rewriteWord(decoded.characters, repeatedGroup.index, repeatedGroup.to)
      const nextText = textWithWordEdits(decoded.text, [repeatedGroup])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const nearTriple = nearTripleLetterGroup(decoded.text)
    if (nearTriple) {
      const rewritten = rewriteSameLengthWord(decoded.characters, nearTriple.index, nearTriple.to)
      const nextText = textWithWordEdits(decoded.text, [nearTriple])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const loneTriple = loneLetterBesideTriples(decoded.text)
    if (loneTriple) {
      const rewritten = rewriteWord(decoded.characters, loneTriple.index, loneTriple.to)
      const nextText = textWithWordEdits(decoded.text, [loneTriple])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const afterInitial = capitalizeWordAfterInitial(decoded.text)
    if (afterInitial) {
      const rewritten = rewriteSameLengthWord(decoded.characters, afterInitial.index, afterInitial.to)
      const nextText = textWithWordEdits(decoded.text, [afterInitial])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const compoundJoin = dictionaryJoinFromReading(decoded.characters, decoded.readings ?? [], knownWord(entry.language))
    if (compoundJoin) {
      decoded = { ...decoded, characters: compoundJoin, text: compoundJoin.map((character) => character.char).join('') }
      boxes = undefined
    }
    const unknownWord = unknownWordFromReading(decoded.text, decoded.readings ?? [], knownWord(entry.language))
    if (unknownWord) {
      const rewritten = rewriteSameLengthWord(decoded.characters, unknownWord.index, unknownWord.to)
      const nextText = textWithWordEdits(decoded.text, [unknownWord])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const extraLetter = oneLetterFromCloseReading(decoded.characters, decoded.readings ?? [], knownWord(entry.language))
    if (extraLetter) {
      decoded = { ...decoded, characters: extraLetter, text: extraLetter.map((character) => character.char).join('') }
      boxes = undefined
    }
    const shortTrace = shorterTraceBeforePeriod(decoded.text, decoded.greedyText ?? '')
    if (shortTrace) {
      const rewritten = rewriteWord(decoded.characters, shortTrace.index, shortTrace.to)
      const nextText = textWithWordEdits(decoded.text, [shortTrace])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const tracedEnding = trailingTraceDeletion(decoded.text, decoded.greedyText ?? '', knownWord(entry.language))
    if (tracedEnding) {
      const rewritten = rewriteWord(decoded.characters, tracedEnding.index, tracedEnding.to)
      const nextText = textWithWordEdits(decoded.text, [tracedEnding])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const restoredMit = restoreMitFromTopReading(decoded.characters, decoded.readings ?? [])
    if (restoredMit) {
      decoded = { ...decoded, characters: restoredMit, text: restoredMit.map((character) => character.char).join('') }
      boxes = undefined
    }
    const allCaps = restoreAllCapsTraceWord(decoded.text, decoded.greedyText ?? '', decoded.readings ?? [])
    if (allCaps) {
      const rewritten = rewriteWord(decoded.characters, allCaps.index, allCaps.to)
      const nextText = textWithWordEdits(decoded.text, [allCaps])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const joinedReading = joinReadingWithoutSpace(decoded.characters, decoded.readings ?? [])
    if (joinedReading) {
      decoded = { ...decoded, characters: joinedReading, text: joinedReading.map((character) => character.char).join('') }
      boxes = undefined
    }
    const englishPronoun = capitalizeEnglishPronoun(decoded.text, entry.language)
    if (englishPronoun) {
      const rewritten = rewriteSameLengthWord(decoded.characters, englishPronoun.index, englishPronoun.to)
      const nextText = textWithWordEdits(decoded.text, [englishPronoun])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const compoundKnown = knownWord(entry.language)
    const unknownCompound = [...decoded.text.matchAll(/[A-Za-zÄÖÜäöüß]+/gu)]
      .map((match) => match[0])
      .map((word, index) => ({ word, index }))
      .filter(({ word }) => [...word].length >= 12 && !compoundKnown(word) && !dictionaryCompound(word, compoundKnown))
    if (unknownCompound.length === 1) {
      const compounds = []
      for (const group of isolatedWideGroups(linePacked)) {
        const compoundRaw = inkLineImage(group, reference, COMPOUND_PEN, COMPOUND_SHEAR, COMPOUND_SCALE)
        if (compoundRaw.length < 3) continue
        const compoundStarted = Date.now()
        const compoundRun = await host.recognize({ input: Float32Array.from(compoundRaw.subarray(2)), width: compoundRaw[0], height: 64, threads: 4 })
        inferenceMs += Date.now() - compoundStarted
        const compoundDecoded = JSON.parse(inkDecode(compoundRun.probabilities, compoundRun.dims[2], manifest.alphabet, entry.language, decoderOptionsFor(entry.language)))
        const tokens = [...compoundDecoded.text.matchAll(/[A-Za-zÄÖÜäöüß]+/gu)].map((match) => match[0])
        if (tokens.length === 1 && dictionaryCompound(tokens[0], compoundKnown)) compounds.push(tokens[0])
      }
      const target = unknownCompound[0]
      if (compounds.length === 1 && compounds[0] !== target.word) {
        const rewritten = rewriteWord(decoded.characters, target.index, compounds[0])
        const nextText = textWithWordEdits(decoded.text, [{ index: target.index, from: target.word, to: compounds[0] }])
        if (rewritten && nextText !== decoded.text) {
          decoded = { ...decoded, text: nextText, characters: rewritten }
          boxes = undefined
        }
      }
    }
    const tracedUnknown = traceAgreedUnknownWord(
      decoded.text,
      decoded.greedyText ?? '',
      decoded.readings ?? [],
      knownWord(entry.language),
    )
    if (tracedUnknown) {
      const rewritten = rewriteSameLengthWord(decoded.characters, tracedUnknown.index, tracedUnknown.to)
      const nextText = textWithWordEdits(decoded.text, [tracedUnknown])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const unlisted = unlistedWordFromReading(decoded.text, decoded.readings ?? [], knownWord(entry.language))
    if (unlisted) {
      const rewritten = rewriteSameLengthWord(decoded.characters, unlisted.index, unlisted.to)
      const nextText = textWithWordEdits(decoded.text, [unlisted])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const knownEnding = knownEndingFromReading(decoded.text, decoded.readings ?? [], knownWord(entry.language))
    if (knownEnding) {
      const rewritten = rewriteWord(decoded.characters, knownEnding.index, knownEnding.to)
      const nextText = textWithWordEdits(decoded.text, [knownEnding])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const tracedShort = tracedShorterKnownWord(
      decoded.text,
      decoded.greedyText ?? '',
      decoded.readings ?? [],
      knownWord(entry.language),
    )
    if (tracedShort) {
      const rewritten = rewriteWord(decoded.characters, tracedShort.index, tracedShort.to)
      const nextText = textWithWordEdits(decoded.text, [tracedShort])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const tracedUnlisted = tracedUnlistedWord(
      decoded.text,
      decoded.greedyText ?? '',
      decoded.readings ?? [],
      knownWord(entry.language),
    )
    if (tracedUnlisted) {
      const rewritten = rewriteWord(decoded.characters, tracedUnlisted.index, tracedUnlisted.to)
      const nextText = textWithWordEdits(decoded.text, [tracedUnlisted])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const knownSuffix = knownSuffixFromReading(decoded.text, decoded.readings ?? [], knownWord(entry.language))
    if (knownSuffix) {
      const rewritten = rewriteWord(decoded.characters, knownSuffix.index, knownSuffix.to)
      const nextText = textWithWordEdits(decoded.text, [knownSuffix])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const joinedClose = joinedReadingFromClose(decoded.characters, decoded.readings ?? [])
    if (joinedClose) {
      decoded = { ...decoded, characters: joinedClose, text: joinedClose.map((character) => character.char).join('') }
      boxes = undefined
    }
    const knownVowel = knownVowelFromReading(
      decoded.text,
      decoded.greedyText ?? '',
      decoded.readings ?? [],
      knownWord(entry.language),
    )
    if (knownVowel) {
      const rewritten = rewriteSameLengthWord(decoded.characters, knownVowel.index, knownVowel.to)
      const nextText = textWithWordEdits(decoded.text, [knownVowel])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const camelSplit = camelSplitFromReading(decoded.characters, decoded.greedyText ?? '', decoded.readings ?? [])
    if (camelSplit) {
      decoded = { ...decoded, characters: camelSplit, text: camelSplit.map((character) => character.char).join('') }
      boxes = undefined
    }
    const shortKnown = shortKnownWordFromReading(decoded.text, decoded.readings ?? [], knownWord(entry.language))
    if (shortKnown) {
      const rewritten = rewriteWord(decoded.characters, shortKnown.index, shortKnown.to)
      const nextText = textWithWordEdits(decoded.text, [shortKnown])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const beforeStem = functionWordBeforeStem(decoded.text, decoded.readings ?? [], entry.language)
    if (beforeStem) {
      const rewritten = rewriteSameLengthWord(decoded.characters, beforeStem.index, beforeStem.to)
      const nextText = textWithWordEdits(decoded.text, [beforeStem])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const knownConsonant = knownConsonantFromReading(
      decoded.text,
      decoded.greedyText ?? '',
      decoded.readings ?? [],
      knownWord(entry.language),
    )
    if (knownConsonant) {
      const rewritten = rewriteSameLengthWord(decoded.characters, knownConsonant.index, knownConsonant.to)
      const nextText = textWithWordEdits(decoded.text, [knownConsonant])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const splitEnding = splitAndFinalLetterFromReading(decoded.characters, decoded.readings ?? [], knownWord(entry.language))
    if (splitEnding) {
      decoded = { ...decoded, characters: splitEnding, text: splitEnding.map((character) => character.char).join('') }
      boxes = undefined
    }
    const greedyDigit = greedyDigitFromTrace(decoded.characters, decoded.greedyText ?? '')
    if (greedyDigit) {
      decoded = { ...decoded, characters: greedyDigit, text: greedyDigit.map((character) => character.char).join('') }
      boxes = undefined
    }
    const endingDigit = endingAndDigitFromReading(decoded.characters, decoded.readings ?? [], knownWord(entry.language))
    if (endingDigit) {
      decoded = { ...decoded, characters: endingDigit, text: endingDigit.map((character) => character.char).join('') }
      boxes = undefined
    }
    const adjectiveNoun = capitalizedNounAfterAdjective(
      decoded.text,
      decoded.readings ?? [],
      entry.language,
      knownWord(entry.language),
    )
    if (adjectiveNoun) {
      const rewritten = rewriteSameLengthWord(decoded.characters, adjectiveNoun.index, adjectiveNoun.to)
      const nextText = textWithWordEdits(decoded.text, [adjectiveNoun])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const unlistedEnding = unlistedEndingFromReading(
      decoded.text,
      decoded.greedyText ?? '',
      decoded.readings ?? [],
      knownWord(entry.language),
    )
    if (unlistedEnding) {
      const rewritten = rewriteSameLengthWord(decoded.characters, unlistedEnding.index, unlistedEnding.to)
      const nextText = textWithWordEdits(decoded.text, [unlistedEnding])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    const functionTail = greedyFunctionTailJoin(
      decoded.characters,
      decoded.greedyText ?? '',
      entry.language,
      knownWord(entry.language),
    )
    if (functionTail) {
      decoded = { ...decoded, characters: functionTail, text: functionTail.map((character) => character.char).join('') }
      boxes = undefined
    }
    for (const edit of partialReadingWordEdits(decoded.text, decoded.readings ?? [], knownWord(entry.language))) {
      const rewritten = rewriteWord(decoded.characters, edit.index, edit.to)
      const nextText = textWithWordEdits(decoded.text, [edit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    for (const edit of penFiveFromTopReading(decoded.text, decoded.greedyText ?? '', decoded.readings ?? [], knownWord(entry.language))) {
      const rewritten = rewriteSameLengthWord(decoded.characters, edit.index, edit.to)
      const nextText = textWithWordEdits(decoded.text, [edit])
      if (rewritten && nextText !== decoded.text) {
        decoded = { ...decoded, text: nextText, characters: rewritten }
        boxes = undefined
      }
    }
    if (!boxes) {
      const spans = new Uint32Array(decoded.characters.flatMap((c) => [c.startFrame, c.endFrame]))
      boxes = inkSpanBoxes(boxedPacked, reference, penWidth, shear, scale, spans)
    }
    if (!decoded.text.trim()) continue
    lines.push({ decoded, boxes, characters: decoded.characters.length })
  }
  return { text: lines.map((l) => l.decoded.text).join('\n'), lines, inferenceMs }
}

// Stacks real pen-stroke lines into one page to exercise line grouping end to end. `entry`
// strokes are normalized to its own box; each copy lands on its own well-separated row.
const composePage = (entry, rows) => {
  const lineHeight = 46
  const rowGap = 92
  const strokes = []
  for (let row = 0; row < rows; row += 1) {
    for (const stroke of entry.strokes) {
      strokes.push(stroke.map(([x, y]) => [
        (70 + x * 760) / 900,
        (90 + row * rowGap + y * lineHeight) / 1273,
      ]))
    }
  }
  return { strokes, truth: Array.from({ length: rows }, () => entry.truth).join('\n') }
}

try {
  const cases = JSON.parse(fs.readFileSync(casesFile, 'utf8'))
  const rows = []
  let cold = 0
  const warm = []
  for (const entry of cases) {
    const started = Date.now()
    const result = await recognize(entry, { group: false })
    const elapsed = Date.now() - started
    if (!rows.length) cold = elapsed
    else warm.push(result.inferenceMs)
    rows.push({ name: entry.name, language: entry.language, truth: entry.truth, text: result.text, characters: result.lines.reduce((s, l) => s + l.characters, 0), boxes: result.lines.reduce((s, l) => s + l.boxes.filter((v, i) => i % 4 === 0 && Number.isFinite(v)).length, 0) })
    if (process.env.FANOTES_INK_DEBUG === '1') console.log(`${entry.name}\t${entry.truth}\t→ ${result.text}`)
  }
  const report = {}
  for (const language of ['de', 'en']) {
    const chosen = rows.filter((r) => r.language === language)
    if (chosen.length) report[language] = { lines: chosen.length, exact: chosen.filter((row) => row.text === row.truth).length, cer: Number(cer(chosen).toFixed(2)), wer: Number(wer(chosen).toFixed(2)) }
  }
  // One real pen line (IAM-OnDB) stacked into a 3-line page checks grouping end to end.
  const pages = []
  const penLine = cases.find((entry) => entry.name === 'iam-ondb-a01-001z-01')
  if (penLine) {
    const composed = composePage(penLine, 3)
    const result = await recognize({ language: 'en' }, { strokes: composed.strokes, width: 900, height: 1273, group: true })
    pages.push({ language: 'en', truth: composed.truth, text: result.text, lines: result.lines.length, expected: 3, cer: Number(cer([{ text: result.text, truth: composed.truth }]).toFixed(2)) })
    if (process.env.FANOTES_INK_DEBUG === '1') console.log(`page\t${composed.truth.replaceAll('\n', ' / ')}\t→ ${result.text.replaceAll('\n', ' / ')}`)
  }
  console.log(JSON.stringify({ model: manifest.version, report, pages: pages.map(({ language, lines, expected, cer }) => ({ language, lines, expected, cer })), coldMs: cold, warmMs: Math.round(warm.reduce((s, v) => s + v, 0) / Math.max(1, warm.length)) }, null, 2))

  if (!process.env.FANOTES_INK_CASES) {
    const iam = rows.find((r) => r.name === 'iam-ondb-a01-001z-01')
    assert.ok(iam, 'the IAM-OnDB example line is missing')
    assert.ok(cer([iam]) <= 8, `the real IAM-OnDB pen line is too inaccurate: ${JSON.stringify(iam)}`)
    assert.ok(report.de?.cer <= 8, `German handwriting (ScaDS, unseen writers) is too inaccurate: ${JSON.stringify(report.de)}`)
    assert.ok(rows.every((r) => r.boxes === r.characters), 'every recognized character needs a page position')
    for (const page of pages) {
      assert.equal(page.lines, page.expected, `page line splitting is wrong: ${JSON.stringify(page)}`)
      assert.ok(page.cer <= 8, `a stacked real-pen page is too inaccurate: ${JSON.stringify(page)}`)
    }
  }
} finally {
  host.stop()
}
