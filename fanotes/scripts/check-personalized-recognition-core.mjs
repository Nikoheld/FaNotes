// Characterization test for src/lib/personalizedRecognitionCore.ts.
//
// The shared helpers replaced private copies in the personalized text, raster
// and line recognizers. This check keeps the verbatim old implementations
// below and proves the shared ones return identical values on a broad sample,
// so the refactor cannot change recognition behaviour.
//
//   node scripts/check-personalized-recognition-core.mjs
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const core = await server.ssrLoadModule('/src/lib/personalizedRecognitionCore.ts')
  const { GERMAN_COMMON_WORDS } = await server.ssrLoadModule('/../src/data/germanLanguage.ts')
  const { ENGLISH_COMMON_WORDS } = await server.ssrLoadModule('/../src/data/englishLanguage.ts')
  const { normalizeGermanSharpS } = await server.ssrLoadModule('/../src/lib/orthography.ts')
  const { isExtendedNeuralContextWord } = await server.ssrLoadModule('/src/lib/neuralWordContext.ts')

  // ---- verbatim copies of the code that was removed -------------------------
  const lexicons = { de: GERMAN_COMMON_WORDS, en: ENGLISH_COMMON_WORDS }
  const oldTextKnownWordRatio = (value, language) => {
    const locale = language === 'de' ? 'de' : 'en'
    const words = normalizeGermanSharpS(value)
      .toLocaleLowerCase(locale)
      .match(language === 'de' ? /[a-zäöü]{2,}/giu : /[a-z]{2,}/giu) ?? []
    if (!words.length) return 0
    return words.filter((word) => (
      lexicons[language].has(word) || isExtendedNeuralContextWord(word, language)
    )).length / words.length
  }
  const oldLineKnownWordRatio = (value, language) => {
    const words = normalizeGermanSharpS(value)
      .toLocaleLowerCase(language === 'de' ? 'de-CH' : 'en-US')
      .match(language === 'de' ? /[a-zäöü]{2,}/giu : /[a-z]{2,}/giu) ?? []
    if (!words.length) return 0
    const lexicon = language === 'de' ? GERMAN_COMMON_WORDS : ENGLISH_COMMON_WORDS
    return words.filter((word) => lexicon.has(word) || isExtendedNeuralContextWord(word, language)).length /
      words.length
  }
  const oldVisible = (value) => Array.from(value).filter((character) => !/\s/u.test(character)).length
  const oldMedian = (values) => {
    if (!values.length) return 0
    const sorted = [...values].sort((first, second) => first - second)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2
  }
  const oldLongCommon = (language, lower) => [...lexicons[language]]
    .filter((candidate) => Array.from(candidate).length === Array.from(lower).length)

  // ---- samples ----------------------------------------------------------------
  const samples = [
    '', ' ', 'a', 'Haus', 'das Haus ist gross', 'Straße und Maß', 'STRASSE', 'Ärger über Öl',
    'the quick brown fox', 'The House is big', 'x_1 + 2', 'Version 2', 'ab cd ef', 'ß', 'ẞ',
    'schule  mit\ttab\nund zeile', '😀 emoji 𝒳 astral', 'Fabio taboo zeile zeit', 'computer', 'grösser',
  ]
  for (const list of [GERMAN_COMMON_WORDS, ENGLISH_COMMON_WORDS]) {
    const words = [...list]
    for (let index = 0; index < words.length; index += Math.max(1, Math.floor(words.length / 60))) {
      samples.push(words[index], `${words[index]} ${words[(index * 7) % words.length]} qzxv`)
    }
  }

  for (const language of ['de', 'en']) {
    for (const sample of samples) {
      assert.equal(core.knownWordRatio(sample, language), oldTextKnownWordRatio(sample, language), `text ratio ${language} ${JSON.stringify(sample)}`)
      assert.equal(core.knownWordRatio(sample, language), oldLineKnownWordRatio(sample, language), `line ratio ${language} ${JSON.stringify(sample)}`)
      const lower = sample.toLocaleLowerCase(language === 'de' ? 'de-CH' : 'en-US')
      assert.equal(core.lowerCaseForLanguage(sample, language), lower)
      assert.equal(core.lowerCaseForLanguage(sample, language), sample.toLocaleLowerCase(language))
      assert.equal(
        core.isKnownWord(lower, language),
        lexicons[language].has(lower) || isExtendedNeuralContextWord(lower, language),
      )
      assert.equal(core.isCommonWord(lower, language), lexicons[language].has(lower))
    }
    for (let length = 0; length <= 30; length += 1) {
      const probe = 'x'.repeat(length)
      assert.deepEqual([...core.commonWordsOfLength(language, length)], oldLongCommon(language, probe), `bucket ${language} ${length}`)
      // Repeated calls reuse the bucket and never mutate it.
      assert.equal(core.commonWordsOfLength(language, length), core.commonWordsOfLength(language, length))
    }
  }
  for (const sample of samples) assert.equal(core.visibleCharacterCount(sample), oldVisible(sample), `visible ${JSON.stringify(sample)}`)
  assert.equal(core.recognitionLocale('de'), 'de-CH')
  assert.equal(core.recognitionLocale('en'), 'en-US')

  for (const values of [[], [3], [1, 2], [5, 1, 3], [2, 2, 9, 1], [0.5, -1, 7.25, 3]]) {
    assert.equal(core.median(values), oldMedian(values))
  }
  assert.equal(core.median([4, 1, 3]), 3, 'median input stays unsorted')
  const input = [3, 1, 2]
  core.median(input)
  assert.deepEqual(input, [3, 1, 2])

  assert.equal(core.clamp(2), 1)
  assert.equal(core.clamp(-2), 0)
  assert.equal(core.clamp(0.4), 0.4)
  assert.equal(core.clamp(9, 1, 5), 5)
  assert.equal(core.clamp(-9, 1, 5), 1)
  assert.equal(core.clamp(3, 1, 5), 3)

  console.log('Shared personalized-recognition core matches the removed per-module copies.')
} finally {
  await server.close()
}
