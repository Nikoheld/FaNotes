// Spell checker and autocorrect quality on a corpus of Swiss school notes (German CH/DE, English,
// French, mixed), plus unit tests for each rule of src/lib/spellingQuality.ts.
//
//   node scripts/check-spelling-quality.mjs          asserts the thresholds below
//   node scripts/spelling-quality/measure.mjs         prints every metric (FANOTES_SPELL_VERBOSE=1 lists the problem words)
//
// The corpus and the typo injection are in scripts/spelling-quality/; the generator is seeded, so a
// failure reproduces. "Wrong autocorrects" (a correct word, a name or a Swiss spelling rewritten, or a
// typo turned into the wrong word) are the worst error and have a threshold of zero.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { readFile } from 'node:fs/promises'
import { measure } from './spelling-quality/measure.mjs'
import { ANDROID_VOCABULARY_FILE, schoolVocabularyFile } from './export-school-vocabulary.mjs'

const appRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

/* ---------- corpus metrics ---------- */

const { metrics, problems } = await measure()
const show = (name) => `${name}: ${problems[name]?.slice(0, 12).join('; ')}`
console.log(JSON.stringify({ ...metrics, kinds: undefined }))

assert.ok(metrics.words >= 1800 && metrics.nonWordTypos >= 150, 'the corpus keeps its size')
assert.ok(metrics.falsePositiveRate <= 0.5, `correct words underlined: ${metrics.falsePositiveRate} % (${show('falseFlags')})`)
assert.ok(metrics.holdoutFalsePositiveRate <= 1, `held-out notes: ${metrics.holdoutFalsePositiveRate} % (${show('holdoutFlags')})`)
assert.equal(metrics.holdoutRewrites, 0, 'a held-out word is never rewritten')
assert.ok(metrics.recall >= 99.5, `typos underlined: ${metrics.recall} % (${show('missed')})`)
assert.ok(metrics.top1 >= 80, `fix first among the suggestions: ${metrics.top1} % (${show('notTop3')})`)
assert.ok(metrics.top3 >= 93, `fix in the first three suggestions: ${metrics.top3} %`)
assert.equal(metrics.autocorrectWrong, 0, `autocorrect never picks a wrong word: ${show('wrongFix')}`)
assert.equal(metrics.falseAutocorrects, 0, `autocorrect never rewrites a correct word: ${show('falseAutocorrects')}`)
assert.equal(metrics.neverAutocorrected, 0, `names, Swiss spellings and subject terms are never rewritten: ${show('neverAutocorrected')}`)
assert.equal(metrics.neverFlagged, 0, `names, Swiss spellings and subject terms are never underlined: ${show('neverFlagged')}`)
assert.ok(metrics.autocorrectFixedRate >= 50, `typos fixed while typing: ${metrics.autocorrectFixedRate} %`)
assert.equal(metrics.capsFlagged, metrics.capsCases, `lowercase nouns after an article are underlined: ${show('capsMissed')}`)
assert.equal(metrics.capsFixed, metrics.capsCases, 'and capitalised while typing')
assert.equal(metrics.capsWrongFlags, 0, `valid lowercase words stay: ${show('capsWrongFlags')}`)
assert.ok(metrics.suggestMsP95 < 1500, `suggestions stay fast: p95 ${metrics.suggestMsP95} ms`)

/* ---------- rules ---------- */

const server = await createServer({ root: appRoot, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true }, appType: 'custom', logLevel: 'error' })
try {
  const quality = await server.ssrLoadModule('/src/lib/spellingQuality.ts')
  const vocabulary = await server.ssrLoadModule('/src/lib/spellingVocabulary.ts')

  // Umlaut digraphs.
  assert.deepEqual(quality.umlautVariants('Woerterbuch'), ['wörterbuch'])
  assert.deepEqual(quality.umlautVariants('fuer'), ['für'])
  assert.deepEqual(quality.umlautVariants('Aerger').slice(0, 1), ['ärger'])
  assert.deepEqual(quality.umlautVariants('neue'), [], 'a diphthong is no digraph')
  assert.deepEqual(quality.umlautVariants('Haus'), [])
  assert.ok(quality.umlautVariants('Aepfel und Oel').length >= 1)
  const known = new Set(['für', 'wörterbuch', 'schüler', 'können'])
  const isWord = (word) => known.has(word.toLowerCase())
  assert.equal(quality.digraphAutocorrect('fuer', { language: 'de', sentenceStart: false }, isWord)?.word, 'für')
  assert.equal(quality.digraphAutocorrect('koennen', { language: 'de', sentenceStart: false }, isWord)?.word, 'können')
  assert.equal(quality.digraphAutocorrect('Fuer', { language: 'de', sentenceStart: true }, isWord)?.word, 'Für', 'a sentence opener')
  assert.equal(quality.digraphAutocorrect('Schueler', { language: 'de', sentenceStart: false }, isWord), null, 'a capitalised word mid-sentence may be a name')
  assert.equal(quality.digraphAutocorrect('fuer', { language: 'en', sentenceStart: false }, isWord), null, 'only in German passages')
  assert.equal(quality.digraphAutocorrect('fuer', { language: null, sentenceStart: false }, isWord), null)

  // Phonetics: words that sound alike share a key.
  assert.equal(quality.colognePhonetics('Physik'), quality.colognePhonetics('Fisik'))
  assert.equal(quality.colognePhonetics('Meier'), quality.colognePhonetics('Mayer'))
  assert.notEqual(quality.colognePhonetics('Haus'), quality.colognePhonetics('Maus'))
  assert.equal(quality.phoneticKey('photosynthesis', 'en'), quality.phoneticKey('fotosynthesis', 'en'))

  // Re-ranking: the digraph reading first, a changed first letter down, a sound-alike up.
  const fake = (word, score, language = 'de') => ({ word, distance: 1, score, language })
  const refined = quality.refineSuggestions('Woerterbuch', ['de'], [fake('Werterbuch', 120), fake('Wortbuch', 130)], { isWord: (word) => word === 'wörterbuch' }, 6)
  assert.equal(refined[0].word, 'Wörterbuch', 'the umlaut reading is first and keeps the typed capital')
  const byLetter = quality.refineSuggestions('zhe', ['en'], [fake('she', 100, 'en'), fake('zoe', 110, 'en')], { isWord: () => false }, 6)
  assert.equal(byLetter[0].word, 'zoe', 'a candidate with the typed first letter beats one with another')
  const sound = quality.refineSuggestions('Fisik', ['de'], [fake('Fink', 105), fake('Physik', 121)], { isWord: () => false }, 6)
  assert.equal(sound[0].word, 'Physik', 'the sound-alike moves up')
  assert.equal(quality.refineSuggestions('abc', ['de'], [fake('a b', 100)], { isWord: () => false }, 6)[0].word, 'a b', 'a split suggestion stays')

  // Autocorrect decision.
  const decide = (typed, candidates, extra = {}) => quality.decideRefinedAutocorrect({ typed, language: 'de', sentenceStart: false, candidates, ...extra })
  const near = (word, score, rawScore = score) => ({ ...fake(word, score), rawScore })
  assert.equal(decide('Wret', [near('Wert', 96), near('Wetter', 130)])?.word, 'Wert')
  assert.equal(decide('wret', [near('wert', 96), near('wart', 110)]), null, 'two close candidates: ask, do not guess')
  assert.equal(decide('evry', [near('very', 100), near('every', 103)]), null)
  assert.equal(decide('sehen', [near('stehen', 140)]), null, 'a far reach is not applied')
  assert.equal(decide('Wret', [near('Bret', 96)]), null, 'another first letter')
  assert.equal(decide('NASA', [near('NAS', 96)]), null, 'acronym')
  assert.equal(decide('iPhoen', [near('iPhone', 96)]), null, 'camelCase')
  assert.equal(decide('Wret', [near('Wert', 96)], { language: 'en' }), null, 'a capitalised word inside English text is a name')
  assert.equal(decide('Wret', [near('Wert', 96)], { language: 'fr' }), null, 'and inside French text')
  assert.equal(decide('Wret', [near('Wert', 96)], { language: 'fr', sentenceStart: true })?.word, 'Wert')
  assert.equal(decide('reagiren', [near('reagieren', 103, 121), near('realiren', 145, 145)])?.word, 'reagieren')
  assert.equal(decide('shehen', [near('sehen', 103, 121), near('stehen', 130, 130)]), null, 'the sound bonus alone never decides')
  assert.equal(decide('ab', [near('an', 96)]), null, 'too short')

  // German capitalisation.
  assert.equal(quality.capitalisationFix('die', 'schule'), 'Schule')
  assert.equal(quality.capitalisationFix('Zum', 'beispiel'), 'Beispiel')
  assert.equal(quality.capitalisationFix('das', 'gehen'), null, 'a verb')
  assert.equal(quality.capitalisationFix('die', 'rechte'), null, 'an adjective')
  assert.equal(quality.capitalisationFix('und', 'haus'), null, 'no article in front')
  assert.equal(quality.capitalisationFix('die', 'Schule'), null)
  assert.equal(quality.capitalisationFix('die', 'SCHULE'), null)
  assert.equal(quality.previousWordOf('Wir lesen das text', 14), 'das')
  assert.equal(quality.previousWordOf('Hund,  haus', 7), null)

  // Personal dictionary file.
  const file = quality.serializePersonalDictionary(['Zwingli', 'alpha', 'alpha', 'Beta'])
  assert.deepEqual(quality.parsePersonalDictionary(file), ['alpha', 'Beta', 'Zwingli'])
  assert.deepEqual(quality.parsePersonalDictionary(JSON.stringify({ format: 'fanotes-personal-dictionary-v1', words: ['ok', 'x', '12', 'a b', 5, 'Wörter-Buch'] })), ['ok', 'Wörter-Buch'])
  assert.throws(() => quality.parsePersonalDictionary('{"words":["a"]}'), /personal dictionary/)
  assert.throws(() => quality.parsePersonalDictionary('nonsense'))

  // The school vocabulary is lowercase and without ß.
  assert.ok(vocabulary.isSchoolWord('mitochondrien') && vocabulary.isSchoolWord('velo') && vocabulary.isSchoolWord('maturarbeit'))
  assert.ok([...vocabulary.SCHOOL_VOCABULARY].every((word) => word === word.toLocaleLowerCase('de-CH') && !word.includes('ß')))
  assert.ok(vocabulary.SCHOOL_VOCABULARY.size > 800)
  assert.equal(await readFile(ANDROID_VOCABULARY_FILE, 'utf8'), schoolVocabularyFile(vocabulary.SCHOOL_VOCABULARY), 'the Android copy is current: node scripts/export-school-vocabulary.mjs')
} finally {
  await server.close()
}

console.log('Spelling quality: corpus thresholds and rules ok.')
