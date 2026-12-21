// Conversion card: picking another reading for one character. Every sign of a formula to every letter, the way the app builds
// the texts of the card; places that are no longer clear; and lines that are only partly written in GlyphenWerk.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, fs: { allow: [path.dirname(root)] } }, optimizeDeps: { noDiscovery: true } })
try {
  const { pickedCardTexts, placePickedCharacter } = await server.ssrLoadModule('/src/lib/pickedCharacter.ts')
  const { recognizedLatex, recognizedSentence } = await server.ssrLoadModule('/../src/lib/recognition/mathLayout.ts')
  const { BASE_CATALOG } = await server.ssrLoadModule('/../src/data/catalog.ts')
  const format = { latex: (list) => recognizedLatex(list, []), sentence: recognizedSentence }
  const token = (label) => ({ id: 't', strokes: [], imageData: '', bbox: [0, 0, 1, 1], labelId: label.id, char: label.char, name: label.name, latex: label.latex, confidence: 90, alternatives: [] })
  const isLetter = (label) => ['uppercase', 'lowercase', 'german'].includes(label.category)
  const [signs, letters] = [BASE_CATALOG.filter((label) => !isLetter(label)), BASE_CATALOG.filter(isLetter)]
  let pairs = 0
  for (const sign of signs) for (const letter of letters) {
    const [tokens, next] = [[token(sign)], [token(letter)]]
    const card = pickedCardTexts(tokens, next, { math: true, becomesText: true }, format)
    const shown = format.latex(tokens) // what a formula shows
    assert.equal(placePickedCharacter(card.before, card.after, shown), letter.char, `${sign.char} to ${letter.char}`)
    pairs += 1
  }
  assert.ok(pairs > 5_000, `${pairs} pairs`)
  console.log(`${pairs} pairs of a sign and a letter`)
  const sign = (char) => BASE_CATALOG.find((label) => label.char === char && !isLetter(label))
  const letter = (char) => BASE_CATALOG.find((label) => label.char === char && isLetter(label))
  const beside = pickedCardTexts([token(sign('×'))], [token(letter('x'))], { math: true, becomesText: true }, format)
  assert.equal(placePickedCharacter(beside.before, beside.after, `${beside.before} = 3`), 'x = 3', 'typed text beside the sign stays')

  const pick = placePickedCharacter
  // Typed in front, sharing its start with the reading: never into the typed word.
  assert.equal(pick('3,50', '8,50', '3,75 3,50'), '3,75 8,50')
  assert.equal(pick('3,50', '8,50', '3,50 3,75'), '8,50 3,75')
  assert.equal(pick('3,50', '8,50', '3,50 3,50'), null, 'one of two equal words')
  assert.equal(pick('3', '8', '33'), null, 'one of two equal digits')
  assert.equal(pick('3,50', '8,50', '3,75'), '8,75', 'typed behind the place in the same word')
  assert.equal(pick('3,50', '8,50', '4,50'), null, 'that very place')
  assert.equal(pick('3,50', '8,50', '3,75 4'), null, 'the word is gone')
  assert.equal(pick('der Hund', 'dem Hund', 'die der Hund'), 'die dem Hund', 'a word read too')
  assert.equal(pick('der Hund bellt', 'dem Hund bellt', 'der Hund und der Hund bellt'), null, 'written twice')
  assert.equal(pick('x+y=3', 'x+y=8', 'a+x+y=3 cm'), 'a+x+y=8 cm')
  // Any typed words around: the result has the picked word where the read one was, and every typed word.
  const words = ['3,50', '3,75', 'der', 'die', 'Hund', 'Haus', 'x', '12:45']
  let seed = 7
  const upTo = (count) => { seed = (seed * 48271) % 2147483647; return seed % count }
  let placed = 0
  for (let round = 0; round < 4_000; round += 1) {
    const read = Array.from({ length: 1 + upTo(4) }, () => words[upTo(words.length)])
    const at = upTo(read.length)
    const shown = read.map((text, index) => ({ text, index }))
    for (let count = upTo(3); count > 0; count -= 1) shown.splice(upTo(shown.length + 1), 0, { text: words[upTo(words.length)], index: -1 })
    const text = (list) => list.map((word) => word.text ?? word).join(' ')
    const result = pick(text(read), text(read.with(at, `Q${read[at].slice(1)}`)), text(shown))
    if (result === null) continue
    placed += 1
    assert.equal(result, text(shown.map((word) => (word.index === at ? { text: `Q${word.text.slice(1)}` } : word))), `${text(read)} | ${text(shown)} | ${at}`)
  }
  assert.ok(placed > 2_000, `only ${placed} of 4000 placed`)
  console.log(`${placed} of 4000 placed, the others refused`)
  const long = Array.from({ length: 6_000 }, (_, index) => `w${index}`)
  const started = performance.now()
  assert.equal(pick(long.join(' '), long.with(3_000, 'Q3000').join(' '), `neu ${long.join(' ')} ende`)?.includes('Q3000 '), undefined, 'too long and changed at both ends: refused')
  assert.ok(pick(long.join(' '), long.with(10, 'Q10').join(' '), `${long.join(' ')} ende`).startsWith('w0 w1 '))
  assert.ok(performance.now() - started < 1_500)

  // GlyphenWerk: a part of the line is not learned as the whole line.
  const { looksLikeAnotherText, missingWords } = await server.ssrLoadModule('/src/lib/inkTeaching.ts')
  const { INK_TEACH_PROMPTS } = await server.ssrLoadModule('/src/lib/inkTeachPrompts.ts')
  assert.deepEqual(missingWords('Xaver kauft 28 Hefte und Stifte', 'Xaver kauft 28'), ['Hefte', 'und', 'Stifte'])
  for (const prompts of Object.values(INK_TEACH_PROMPTS)) for (const prompt of prompts) {
    assert.deepEqual(missingWords(prompt, prompt), [], prompt)
    const parts = prompt.split(' ')
    for (let count = 1; count < parts.length; count += 1) {
      const start = parts.slice(0, count).join(' ')
      if (start.length > prompt.length * 0.8) continue
      assert.deepEqual(missingWords(prompt, start), parts.slice(count).filter((word) => /[\p{L}\p{N}]/u.test(word)), `${start} | ${prompt}`)
    }
    // Read badly, every fifth letter wrong: still the whole line.
    const bad = [...prompt].map((char, index) => (index % 5 === 4 && char !== ' ' ? 'j' : char)).join('')
    assert.deepEqual(missingWords(prompt, bad), [], bad)
    assert.equal(looksLikeAnotherText(prompt, bad), false, bad)
    for (const other of prompts) if (other !== prompt) assert.ok(looksLikeAnotherText(prompt, other) || missingWords(prompt, other).length, `${other} | ${prompt}`)
  }

  // Closing the app waits for a line that is still read: not at all when there is none, and never for good.
  const { keepUntilTaught, taughtLineStored } = await server.ssrLoadModule('/src/lib/teachingInProgress.ts')
  const waited = async (limit) => { const begin = performance.now(); const had = await taughtLineStored(limit); return { had, ms: performance.now() - begin } }
  assert.equal((await waited()).had, false, 'nothing taught')
  let stored = false
  const line = () => new Promise((resolve) => { setTimeout(() => { stored = true; resolve() }, 150) })
  void keepUntilTaught(line())
  assert.equal((await waited()).had, true)
  assert.ok(stored, 'the line is stored first')
  assert.equal((await waited()).had, false, 'and then nothing is left to wait for')
  // A second step on the screen (opened again) ends before the line that is still read.
  stored = false
  void keepUntilTaught(line())
  void keepUntilTaught(Promise.resolve())
  await waited()
  assert.ok(stored, 'the earlier line is still waited for')
  await assert.rejects(keepUntilTaught(Promise.reject(new Error('reader'))))
  assert.ok((await waited()).ms < 100, 'a failed reading does not hold the app')
  void keepUntilTaught(new Promise(() => {}))
  const hung = await waited(200)
  assert.ok(hung.ms > 150 && hung.ms < 600, `a reading that never ends: ${hung.ms} ms`)
  console.log('picked-character ok')
} finally {
  await server.close()
}
