// Characterization of the ink word-rule helpers: a deterministic fuzz over rule inputs whose digest was recorded
// from the rules as they are meant today. A refactor must keep it; whoever changes a rule on purpose pins the new digest.
//   node scripts/check-ink-width-choice.mjs            (compare with the pinned digest)
//   node scripts/check-ink-width-choice.mjs --old FILE (digest of another implementation module, e.g. for a refactor)
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'vite'

const PINNED = process.env.INK_WIDTH_PINNED ?? 'b1f76c48fbaf2298fada26b235bfb87f2c3defa702291a0b47995bc87351b09b'
const modulePath = process.argv.includes('--old') ? process.argv[process.argv.indexOf('--old') + 1] : '/src/lib/inkWidthChoice.ts'

let seed = 20261208
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
const pick = (items) => items[Math.floor(random() * items.length)]
const stems = ['wonderful', 'wonderfull', 'beautiful', 'strength', 'strenght', 'Hallo', 'hello', 'Welt', 'Zeit', 'zeig', 'machen', 'machten', 'Kraftwerk', 'Kraftwerke', 'Bücher', 'Bucher', 'house', 'mouse', 'Kraft', 'kräfte', 'Haus', 'Maus', 'strong', 'string', 'thing', 'tiger', 'the', 'then', 'Bild', 'Bilder', 'wunderbar', 'wunderbare', 'international', 'internationale', 'aaa', 'bbb', 'ccc', 'to', 'be', 'Der', 'dem']
const mutate = (word) => {
  const letters = [...word]
  const at = Math.floor(random() * letters.length)
  const kind = random()
  if (kind < 0.3) letters[at] = pick([...'aeiounrdbfhlt'])
  else if (kind < 0.5) letters.splice(at, 0, pick([...'aeiourn']))
  else if (kind < 0.7 && letters.length > 2) letters.splice(at, 1)
  else if (kind < 0.85) letters[at] = letters[at] === letters[at].toLowerCase() ? letters[at].toUpperCase() : letters[at].toLowerCase()
  return letters.join('')
}
const sentence = () => Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick(stems))
const known = (word) => { let h = 7; for (const c of word.toLowerCase()) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0; return h % 3 !== 0 }
const oneEdit = (list) => { const copy = [...list]; const at = Math.floor(random() * copy.length); copy[at] = mutate(copy[at]); return copy }

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const rules = await server.ssrLoadModule(modulePath)
  const hash = createHash('sha256')
  const hits = new Map()
  const record = (name, value) => { if (value) hits.set(name, (hits.get(name) ?? 0) + 1); hash.update(`${name}:${JSON.stringify(value ?? null)}\n`) }
  for (let round = 0; round < 30000; round += 1) {
    const words = sentence()
    const text = words.join(' ')
    const alt = oneEdit(words)
    const readings = [text, alt.join(' '), oneEdit(words).join(' '), oneEdit(alt).join(' ')]
      .map((reading, index) => ({ text: reading, score: -index * random() * 0.9 }))
    const greedy = alt.join(' ')
    const language = pick(['de', 'en'])
    record('larger', rules.largerScaleGrowsOneWord(text, alt.join(' '), known))
    record('keeps', rules.widthReadingKeepsKnownWords(text, alt.join(' '), known))
    record('becomes', rules.oneUnknownWordBecomesKnown(text, alt.join(' '), known))
    record('narrow', rules.narrowScaleKeepsKnownWords(text, alt.join(' '), known))
    record('crop', rules.longerKnownCropWord(words[0], alt[0], known))
    record('lowShort', rules.lowercaseShortBeamWord(text, readings))
    record('unknown', rules.unknownWordFromReading(text, readings, known))
    record('unlisted', rules.unlistedWordFromReading(text, readings, known))
    record('ending', rules.knownEndingFromReading(text, readings, known))
    record('tracedShort', rules.tracedShorterKnownWord(text, greedy, readings, known))
    record('tracedUnlisted', rules.tracedUnlistedWord(text, greedy, readings, known))
    record('suffix', rules.knownSuffixFromReading(text, readings, known))
    record('vowel', rules.knownVowelFromReading(text, greedy, readings, known))
    record('shortKnown', rules.shortKnownWordFromReading(text, readings, known))
    record('functionStem', rules.functionWordBeforeStem(text, readings, language))
    record('consonant', rules.knownConsonantFromReading(text, greedy, readings, known))
    record('partial', rules.partialReadingWordEdits?.(text, readings, known))
    record('transposed', rules.transposedTraceWord?.(text, greedy, known))
    const characters = [...text].map((char) => ({ char, alternatives: random() < 0.2 ? [{ char: pick([...'aäfnbB\'']), confidence: random() }] : [] }))
    record('finalize', rules.finalizeInkLineText({ text, greedyText: greedy, characters, readings }, known, { language, personal: [pick(stems)] }))
    record('join', rules.splitFunctionWordJoin?.(characters, readings, known))
    record('split', rules.splitAndFinalLetterFromReading?.(characters, readings, known))
    record('close', rules.joinedReadingFromClose?.(characters, readings))
    record('camel', rules.camelSplitFromReading?.(characters, greedy, readings))
    record('dict', rules.dictionaryJoinFromReading?.(characters, readings, known))
  }
  if (process.env.INK_WIDTH_HITS) console.log(JSON.stringify([...hits]))
  const digest = hash.digest('hex')
  if (process.argv.includes('--old')) { console.log(digest); process.exit(0) }
  assert.equal(digest, PINNED, `ink word rules changed (digest ${digest})`)
  console.log('Ink word rules unchanged: 30000 fuzz rounds across 18 rules match the pinned digest.')
} finally {
  await server.close()
}
