// Text lines on the pages that used to be grouped wrongly: tight lines, a large heading, a drawing beside the text, lines
// written in many small pieces. Uses the app's grouping (wasm + src/lib/inkLineRepair.ts) and no model, so it takes seconds.
//   node scripts/check-ink-line-repair.mjs [--source <another fanotes folder>]
// Fail-before: with --source pointing at a checkout without the repair, the first four checks fail. At fca564266 the grids drawn after the words and the shared cross strokes fail.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'
import { markedPages } from './lib/ink-marks-pages.mjs'
import { schoolPages } from './lib/school-bench-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = process.argv.indexOf('--source')
const source = at < 0 ? appRoot : path.resolve(process.argv[at + 1])
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))
const knows = (word) => fs.readFileSync(path.join(source, 'src', 'lib', 'inkRecognition.ts'), 'utf8').includes(word)
const hasMerge = fs.existsSync(path.join(source, 'src', 'lib', 'readingMerge.ts'))
const hasPicked = fs.existsSync(path.join(source, 'src', 'lib', 'pickedCharacter.ts'))
const runtime = await startInkRecognition({ source, entry: `export { groupInkLines${['withoutCrossedOut', 'inkLinesToRead'].filter((name) => knows(`export const ${name}`)).map((name) => `, ${name}`).join('')} } from './src/lib/inkRecognition'
${fs.existsSync(path.join(source, 'src', 'lib', 'inkListNumbers.ts')) ? "export { settleListNumbers } from './src/lib/inkListNumbers'\nexport { readsAsSteps } from './src/lib/inkFormula'" : ''}
${hasMerge ? "export { mergeReading } from './src/lib/readingMerge'" : ''}${hasPicked ? "\nexport { placePickedCharacter } from './src/lib/pickedCharacter'\nexport * from './src/lib/inkTokens'" : ''}
export { loadRecogWasm } from './src/lib/recogCore'${knows('withoutCrossedOut') ? "\nexport { figureStrokes } from './src/lib/inkLineRepair'" : ''}` })
await runtime.app.loadRecogWasm()

const pages = benchPages('tune', fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json'))
/** The true line numbers of every group, e.g. `0,1,2`; a group that mixes lines shows as `1+2`. */
const linesOf = (page) => runtime.app.groupInkLines(page.strokes, page.width, page.height)
  .map((line) => [...new Set(line.strokes.map((index) => page.strokeLines[index]))].sort((a, b) => a - b).join('+')).join(',')

let failed = 0
const check = async (name, run) => {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}: ${error.message.split('\n').slice(0, 6).join(' ')}`)
  }
}
const expectLines = (id) => {
  const page = pages.find((entry) => entry.id === id)
  assert.equal(linesOf(page), page.lines.map((_, index) => index).join(','), id)
}
await check('tightly written lines stay apart', () => { expectLines('tune-dense-a'); expectLines('tune-dense-b') })
await check('a large heading over small text is one line', () => { expectLines('tune-heading'); expectLines('tune-heading-note') })
await check('a drawing joins no line and is not read', () => { expectLines('tune-beside-a'); expectLines('tune-beside-b') })
await check('lines written in many pieces are whole', () => { expectLines('tune-traced-0'); expectLines('tune-traced-1') })
await check('columns are read one after the other, a word list row by row', () => {
  for (const id of ['tune-columns-a', 'tune-columns-b', 'tune-table']) expectLines(id)
})
await check('ordinary pages and slanted lines are unchanged', () => {
  for (const id of ['tune-german-0', 'tune-german-3', 'tune-formula-a', 'tune-rising', 'tune-falling', 'tune-small', 'tune-large']) expectLines(id)
})
await check('every stroke of the writing is in exactly one line, and no stroke is changed', () => {
  for (const page of pages) {
    const before = JSON.stringify(page.strokes)
    const seen = runtime.app.groupInkLines(page.strokes, page.width, page.height).flatMap((line) => line.strokes)
    assert.equal(new Set(seen).size, seen.length, `${page.id}: a stroke is in two lines`)
    const missing = page.strokeLines.filter((line, index) => line >= 0 && !seen.includes(index)).length
    assert.equal(missing, 0, `${page.id}: ${missing} strokes of the writing are in no line`)
    assert.equal(JSON.stringify(page.strokes), before, `${page.id}: the ink changed`)
  }
})
// Fail-before: at 8a77e05ca the two sides of the exercises are one line, and the frames and triangles are read as text.
const school = schoolPages('tune', fixture('recognition-bench-ink.json'))
await check('a school page is read question by question, then the answers, boxes and fractions whole', () => {
  for (const page of school) {
    const order = linesOf(page).split(',')
    assert.ok(!order.some((entry) => entry.includes('+')), `${page.id}: lines mixed: ${order}`)
    assert.deepEqual(order.filter((entry) => entry !== ''), [...order].filter((entry) => entry !== '').sort((a, b) => a - b), `${page.id}: reading order`)
  }
})
await check('frames and figures of a school page are left out, and every stroke of the writing is read', () => {
  for (const page of school) {
    const drawing = []
    const read = runtime.app.groupInkLines(page.strokes, page.width, page.height, drawing).flatMap((line) => line.strokes)
    assert.deepEqual([...read, ...drawing].sort((a, b) => a - b), page.strokes.map((_, index) => index), `${page.id}: every stroke once`)
    assert.equal(drawing.filter((index) => page.strokeLines[index] >= 0).length, 0, `${page.id}: writing taken for a drawing`)
    assert.equal(read.filter((index) => page.strokeLines[index] < 0).length, 0, `${page.id}: a drawing read as text`)
  }
})
await check('the numbers of a list settle the ones that were hard to read, and nothing else', () => {
  const settle = (texts) => {
    const lines = texts.map((text) => ({ text, characters: [...text].map((char) => ({ char, confidence: 90, start: 0, end: 0, bbox: null, alternatives: [] })) }))
    runtime.app.settleListNumbers(lines)
    for (const line of lines) assert.equal(line.characters.map((entry) => entry.char).join(''), line.text)
    return lines.map((line) => line.text.slice(0, 3)).join(' ')
  }
  assert.equal(settle(['(1) eins', '(2) zwei', '() drei', '(A) vier']), '(1) (2) (3) (4)')
  assert.equal(settle(['(n) eins', '(2) zwei', '(3) drei', '(4) vier', '() eins', '(2) zwei']), '(1) (2) (3) (4) (1) (2)', 'a second list')
  for (const same of [['(a) eins', '(b) zwei', '(c) drei'], ['(1) eins', '(x) zwei', '(3) drei'], ['(1) eins', '(A) zwei']]) assert.equal(settle(same), same.map((text) => text.slice(0, 3)).join(' '))
})
await check('a page of worked steps is told from a single formula', () => {
  const page = (...formulas) => ({ confidence: 80, lines: formulas.map((formula) => ({ formula: Boolean(formula) })) })
  assert.equal(runtime.app.readsAsSteps(page(1, 1, 1, 1, 0)), true)
  for (const other of [page(1), page(1, 1, 1), page(1, 1, 1, 1, 0, 0, 0, 0, 0), { ...page(1, 1, 1, 1), confidence: 40 }]) assert.equal(runtime.app.readsAsSteps(other), false)
})
/** The strokes a conversion of `page` does not read, as the app decides it. */
const leftOut = (page) => {
  assert.ok(runtime.app.withoutCrossedOut, 'this build does not say what it leaves out')
  const [drawing, words] = [[], []]
  const lines = runtime.app.groupInkLines(page.strokes, page.width, page.height, drawing)
  for (const line of lines) runtime.app.withoutCrossedOut(page.strokes, line, page.width, page.height, words)
  return { drawing, words, lines }
}
await check('bars, formulas and lists of ordinary pages are not crossed-out words', () => {
  for (const page of pages) if (!page.id.startsWith('tune-crossed')) assert.equal(leftOut(page).words.length, 0, page.id)
})
// Every case for every writer. One lost letter is one too many: a missing word is worse than a crossed-out one too many.
const marked = markedPages(fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json'))
for (const name of new Set(marked.filter((page) => page.expect === 'text').map((page) => page.name))) {
  await check(`all writing is read: ${name}`, () => {
    for (const page of marked.filter((entry) => entry.name === name)) {
      const { drawing, words, lines } = leftOut(page)
      const struck = new Set(page.struck)
      const lost = [...drawing, ...words.flat()].filter((index) => page.strokeLines[index] >= 0 && (!struck.has(index) || name.includes('times')))
      assert.equal(lost.length, 0, `${page.id}: ${lost.length} strokes are left out`)
      if (!page.order) continue
      // Where the grouper takes two entries for one line, as on one writer's grid, the rest must still be in order.
      const order = [...new Set(lines.map((line) => page.strokeLines[line.strokes.find((index) => page.strokeLines[index] >= 0)]).filter((line) => line !== undefined))]
      assert.equal(order.join(), page.order.filter((line) => order.includes(line)).join(), `${page.id}: reading order`)
    }
  })
}
await check('crossed-out words are found, and nothing beside them', () => {
  let found = 0
  let all = 0
  for (const page of marked.filter((entry) => entry.expect === 'crossed')) {
    const { drawing, words } = leftOut(page)
    const struck = new Set(page.struck)
    assert.equal([...drawing, ...words.flat()].filter((index) => !struck.has(index)).length, 0, page.id)
    found += words.length
    all += page.heights.length
  }
  console.log(`     ${found} of ${all} crossed-out words at random heights; the others are read as text`)
  assert.ok(found >= all * 0.33, `${found} of ${all}`)
})
await check('reading what was left out changes no other line', async () => {
  assert.ok(runtime.app.inkLinesToRead, 'this build groups the page anew')
  const free = async () => undefined
  for (const page of [...pages, ...marked.filter((entry) => entry.id.endsWith('/0') && /crossed-out|curve/u.test(entry.name))]) {
    const read = (include) => runtime.app.inkLinesToRead(page.strokes, page.width, page.height, free, include)
    const strokes = (result) => result.lines.map((line) => line.strokes.join())
    const plain = await read()
    const untouched = (extra) => strokes(plain).filter((line) => !strokes(extra).includes(line)).length
    const words = await read({ words: true })
    assert.deepEqual([words.leftOut.words, words.leftOut.drawing], [[], plain.leftOut.drawing], `${page.id}: only the words`)
    assert.ok(untouched(words) <= plain.leftOut.words.length, `${page.id}: lines without a crossed-out word changed`)
    const drawing = await read({ drawing: true })
    assert.deepEqual([drawing.leftOut.drawing, drawing.leftOut.words], [[], plain.leftOut.words], `${page.id}: only the drawing`)
    assert.equal(untouched(drawing), 0, `${page.id}: a line of the writing changed`)
    const all = await read({ words: true, drawing: true })
    assert.deepEqual(all.lines.flatMap((line) => line.strokes).sort((a, b) => a - b), page.strokes.map((_, index) => index), `${page.id}: every stroke is read once`)
  }
})
await check('reading what was left out keeps what the user corrected', () => {
  const merge = runtime.app.mergeReading
  assert.ok(merge, 'this build has no merge for readings')
  // A crossed-out word at every place of the text, and a correction of every word, also right beside it: there and back.
  const words = ['Der', 'Fluss', 'ist\nlang', 'und', 'tief']
  for (let struck = 0; struck <= words.length; struck += 1) {
    const withStruck = (list) => [...list.slice(0, struck), 'breit', ...list.slice(struck)].join(' ')
    for (let typed = 0; typed < words.length; typed += 1) {
      for (const own of words[typed].includes('\n') ? ['IST\nlang', 'ist\nLANG'] : ['GROSS', `${words[typed]}!`, 'zwei neue']) {
        const mine = words.map((word, index) => (index === typed ? own : word))
        const [shown, everything] = [words.join(' '), withStruck(words)]
        assert.equal(merge(shown, everything, shown), everything)
        assert.equal(merge(shown, everything, mine.join(' ')), withStruck(mine), `read ${struck} too, "${own}" at ${typed}`)
        // Two words for one right beside a word that goes away: the typed text may stay instead.
        const back = merge(everything, shown, withStruck(mine))
        if (back !== null || own !== 'zwei neue') assert.equal(back, mine.join(' '), `left out ${struck} again, "${own}" at ${typed}`)
      }
    }
  }
})
await check('a corrected word is never torn, however much it looks like the crossed-out one beside it', () => {
  const merge = runtime.app.mergeReading
  for (const [word, struck, typed] of [
    ['3,50', '3,75', '4,50'], ['12:45', '12:30', '13:45'], ['Süd-Ost', 'Süd-West', 'Nord-Ost'], ['10.6.', '10.5.', '11.6.'],
    ['x=5', 'x=3', 'y=5'], ['E-Bike', 'E-Mail', 'e-Bike'], ['warm', 'kalt', 'WARM'], ['3,50', '3,75', '3,50!'],
  ]) {
    for (const [front, behind] of [['', ''], ['Fr. ', ''], ['', ' Fr.'], ['Brot Fr. ', ' heute'], ['Titel\nBrot ', '\nFr. 3,50'], ['7,20\n', '\n8,10']]) {
      const line = (...middle) => `${front}${middle.join(' ')}${behind}`
      for (const [plain, all, mine, want] of [
        [line(word), line(struck, word), line(typed), line(struck, typed)],
        [line(word), line(word, struck), line(typed), line(typed, struck)],
      ]) {
        assert.equal(merge(plain, all, mine), want, `${JSON.stringify(mine)} with ${JSON.stringify(all)}`)
        assert.equal(merge(all, plain, want), mine, `and back: ${JSON.stringify(want)}`)
      }
    }
  }
})
await check('a line the user deleted, joined or split takes nothing new', () => {
  const merge = runtime.app.mergeReading
  const [one, two] = ['Der Hund schläft', 'Morgen baden wir']
  assert.equal(merge(`${one}\n${two}`, `Gestern ${one}\n${two}`, two), two)
  assert.equal(merge(`${one}\n${two}`, `${one}\n${two} gern`, one), one)
  assert.equal(merge(`Titel\n${one}\n${two}`, `Titel\nGestern ${one}\n${two}`, `Titel\n${two}`), `Titel\n${two}`)
  assert.equal(merge(`Titel\n${one}\n${two}`, `Titel\nGestern ${one}\n${two} gern`, `Titel\n${two}`), `Titel\n${two} gern`, 'the line that is still there does')
  assert.equal(merge(`${one}\n${two}`, `Gestern ${one}\n${two}`, `${one} ${two}`), null, 'joined')
  assert.equal(merge(`${one}\n${two}`, `${one}\nGestern ${two}`, `${one} ${two}`), null, 'joined')
  assert.equal(merge(`${one}\n${two}`, `${one} gern\n${two}`, `Der Hund\nschläft\n${two}`), null, 'split')
  assert.equal(merge(`${one}\n${two}`, `Gestern\n${one}\n${two}`, `${one}!\n${two}`), `Gestern\n${one}!\n${two}`, 'a whole line was crossed out')
  assert.equal(merge(one, `Gestern ${one}`, ''), null, 'an emptied card takes nothing')
})
await check('where it is not clear which word was corrected, the typed text stays', () => {
  const merge = runtime.app.mergeReading
  assert.equal(merge('war breit warm', 'war warm', 'war BREIT warm'), null, 'the crossed-out word itself was corrected')
  assert.equal(merge('das das Haus', 'das Haus', 'das Das Haus'), null, 'which of two equal words was it?')
  assert.equal(merge('3,50\n3,50\n3,50', '3,50\n3,75 3,50\n3,50', '3,50\n4,50\n3,50'), null, 'which of three equal lines was it?')
  assert.equal(merge('3,50 3,75', '3,50', '3,75 4,50'), null, 'one taken out and one added, or both corrected?')
  assert.equal(merge('war warm', 'war kalt warm', 'war kalt WARM'), null, 'the crossed-out word was typed in already, and more changed')
  assert.equal(merge('war warm', 'war kalt warm', 'war kalt warm'), 'war kalt warm')
})
await check('a huge text is refused at once', () => {
  const merge = runtime.app.mergeReading
  const page = (lines) => Array.from({ length: lines }, (_, index) => `Zeile ${index} mit fünf Wörtern`)
  const pressed = (list) => merge(list.join('\n'), [`${list[0]} breit`, ...list.slice(1)].join('\n'), [...list.slice(0, -1), 'GEÄNDERT!'].join('\n'))
  assert.ok(pressed(page(400)), '400 lines are merged')
  const started = performance.now()
  assert.equal(pressed(page(401)), null)
  assert.equal(pressed(page(20_000)), null)
  const long = page(2_000).join(' ')
  assert.equal(merge(`${long}\nEnde`, `${long} breit\nEnde`, `${long}\nENDE`), null, 'one line with thousands of words')
  assert.ok(performance.now() - started < 1_000, `${performance.now() - started} ms`)
})
await check('typing, undoing, reading too and leaving out in any order changes no typed word and doubles none', () => {
  const merge = runtime.app.mergeReading
  let seed = 7
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const upTo = (count) => Math.floor(random() * count)
  const pick = (list) => list[upTo(list.length)]
  const families = [['3,50', '3,75', '4,50', '4,75'], ['12:45', '12:30', '13:45'], ['Süd-Ost', 'Süd-West', 'Nord-Ost'], ['10.6.', '10.5.', '11.6.'], ['x=5', 'x=3', 'y=5'],
    ['E-Bike', 'E-Mail', 'e-Bike'], ['warm', 'kalt', 'WARM', 'warm,'], ['Fr.', 'CHF'], ['das', 'der', 'die'], ['war', 'ist']]
  const alike = (word) => pick(families.find((family) => family.includes(word)) ?? [`${word}!`])
  const any = () => pick(pick(families))
  let id = 0
  const textOf = (lines) => lines.map((line) => line.map((word) => word.text).join(' ')).join('\n')
  const wordsOf = (text) => text.split(/\s+/u).filter(Boolean)
  const count = (words, word) => words.filter((entry) => entry === word).length
  const totals = { presses: 0, refused: 0, corrected: 0, correctedRefused: 0 }
  for (let round = 0; round < 6000; round += 1) {
    const page = Array.from({ length: 1 + upTo(4) }, () => Array.from({ length: 1 + upTo(4) }, () => ({ id: id += 1, text: any(), struck: false })))
    for (let k = 0; k <= upTo(3); k += 1) {
      const line = pick(page)
      const at = pick([0, line.length, upTo(line.length + 1)])
      if (random() < 0.1) page.splice(upTo(page.length + 1), 0, [{ id: id += 1, text: any(), struck: true }])
      else line.splice(at, 0, { id: id += 1, text: random() < 0.7 ? alike(line[Math.min(at, line.length - 1)].text) : any(), struck: true })
    }
    let all = false
    const view = () => page.map((line) => line.filter((word) => all || !word.struck).map(({ id: key, text }) => ({ id: key, text }))).filter((line) => line.length)
    let reading = view()
    let shown = reading.map((line) => line.map((word) => ({ ...word })))
    // As long as words were only corrected, it is known what the result has to be.
    let correctedOnly = true
    const undo = []
    for (let step = 0; step < 6; step += 1) {
      const act = random()
      if (act < 0.5) {
        undo.push(shown.map((line) => line.map((word) => ({ ...word }))))
        const at = upTo(shown.length)
        const line = shown[at]
        if (!line?.length) continue
        const how = random()
        const index = upTo(line.length)
        if (how < 0.6) line[index].text = random() < 0.8 ? alike(line[index].text) : `${line[index].text}${pick(['!', '.', ','])}`
        else {
          correctedOnly = false
          if (how < 0.7) line.splice(index, 1)
          else if (how < 0.82) line.splice(index, 0, { id: id += 1, text: any() })
          else if (how < 0.9) shown.splice(at, 1)
          else if (how < 0.95 && shown[at + 1]) line.push(...shown.splice(at + 1, 1)[0])
          else if (index) shown.splice(at + 1, 0, line.splice(index))
        }
      } else if (act < 0.57 && undo.length) [shown, correctedOnly] = [undo.pop(), false]
      else if (act < 0.63) pick(page).push({ id: id += 1, text: any(), struck: false })
      else {
        all = !all
        const next = view()
        const [before, after, typed] = [reading, next, shown].map(textOf)
        if (before === after) { reading = next; continue }
        const merged = merge(before, after, typed)
        totals.presses += 1
        if (correctedOnly) totals.corrected += 1
        if (merged === null) { totals.refused += 1; if (correctedOnly) totals.correctedRefused += 1; all = !all; continue }
        const story = JSON.stringify({ before, after, typed, merged })
        const known = new Set(reading.flat().map((word) => word.id))
        const added = next.flat().filter((word) => !known.has(word.id)).map((word) => word.text)
        const [typedWords, readWords, mergedWords] = [typed, after, merged].map(wordsOf)
        for (const word of new Set(mergedWords)) {
          assert.ok(typedWords.includes(word) || readWords.includes(word), `"${word}" was neither typed nor read: ${story}`)
          assert.ok(count(mergedWords, word) <= count(typedWords, word) + count(added, word), `"${word}" twice: ${story}`)
        }
        if (correctedOnly) {
          const mine = new Map(shown.flat().map((word) => [word.id, word.text]))
          shown = next.map((line) => line.map((word) => ({ id: word.id, text: mine.get(word.id) ?? word.text })))
          assert.equal(merged, textOf(shown), `a correction changed: ${story}`)
        } else shown = merged.split('\n').map((line) => wordsOf(line).map((text) => ({ id: id += 1, text })))
        reading = next
      }
    }
  }
  assert.ok(totals.correctedRefused < totals.corrected * 0.15, JSON.stringify(totals))
  console.log(`     ${totals.presses} presses, the typed text stayed alone in ${totals.refused}; with corrected words only ${totals.correctedRefused} of ${totals.corrected}`)
})
await check('a picked character changes its own place only', () => {
  const pick = runtime.app.placePickedCharacter
  assert.ok(pick, 'this build rebuilds the whole text')
  const read = 'Der Flüss ist lang\nund tief'
  const picked = 'Der Fluss ist lang\nund tief'
  assert.equal(pick(read, picked, read), picked)
  assert.equal(pick(read, picked, 'Der Flüss ist breit lang\nund tief'), 'Der Fluss ist breit lang\nund tief', 'words read too stay')
  assert.equal(pick(read, picked, 'Der grosse Flüss ist lang\nund TIEF!'), 'Der grosse Fluss ist lang\nund TIEF!', 'typed text before and behind stays')
  assert.equal(pick('Der Fluss ist lang', 'Der Fluss ist lanq', 'Den Fluss ist lang'), 'Den Fluss ist lanq', 'an earlier pick stays')
  assert.equal(pick(read, picked, 'Der Strom ist lang\nund tief'), null, 'the same place typed by the user')
  // The characters of a reading give its text back, with spaces and lines, without the old character recognizer.
  const characters = (text) => [...text].map((char) => ({ char, confidence: 90, alternatives: char === 'ü' ? [{ char: 'u', confidence: 40 }] : [] }))
  const tokens = runtime.app.inkRecognitionTokens({ lines: read.split('\n').map((text) => ({ bbox: {}, characters: characters(text) })) })
  assert.equal(runtime.app.inkTokensText?.(tokens), read)
  assert.equal(runtime.app.inkTokensText(tokens.map((token) => (token.char === 'ü' ? runtime.app.correctInkToken(token, 'ink:u') : token))), picked)
  assert.equal(pick(read, picked, 'Titel\n\nDer Flüss ist lang\nund tief'), 'Titel\n\nDer Fluss ist lang\nund tief', 'a new line above')
})
await check('large writing alone on a page is writing, not a drawing', () => {
  const large = pages.find((page) => page.id === 'tune-heading')
  const only = large.strokes.filter((_, index) => large.strokeLines[index] === 0)
  assert.equal(runtime.app.groupInkLines(only, large.width, large.height).flatMap((line) => line.strokes).length, only.length)
})
await check('2,000 strokes group within a second', () => {
  const page = pages.find((entry) => entry.id === 'tune-dense-a')
  const many = Array.from({ length: 13 }, (_, copy) => page.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, y: (point.y + copy * 0.12) / 1.7 })) }))).flat().slice(0, 2_000)
  const started = performance.now()
  runtime.app.groupInkLines(many, page.width, page.height * 1.7)
  const ms = performance.now() - started
  console.log(`     ${many.length} strokes: ${Math.round(ms)} ms`)
  assert.ok(ms < 1_000, `${Math.round(ms)} ms`)
})
await check('60 large curves on a page of 4,550 strokes are found without comparing all pairs', () => {
  const page = pages.find((entry) => entry.id === 'tune-dense-a')
  const text = Array.from({ length: 40 }, (_, copy) => page.strokes.map((stroke) => stroke.points.map((point) => ({ x: point.x * page.width, y: (point.y + copy * 0.12) * page.height }))))
    .flat().slice(0, 4_490)
  // Beside the writing over its whole height.
  const tall = Math.max(...text.flat().map((point) => point.y))
  const curves = Array.from({ length: 60 }, (_, at) => Array.from({ length: 400 }, (_, step) => ({ x: page.width * (0.1 + step / 500), y: tall * ((at + 0.5) / 60 + 0.03 * Math.sin((step / 400) * Math.PI)) })))
  const paths = [...text, ...curves]
  const boxes = paths.map((points) => ({
    left: Math.min(...points.map((point) => point.x)), right: Math.max(...points.map((point) => point.x)),
    top: Math.min(...points.map((point) => point.y)), bottom: Math.max(...points.map((point) => point.y)),
  }))
  const started = performance.now()
  const found = runtime.app.figureStrokes(paths, boxes, 35)
  const ms = performance.now() - started
  console.log(`     ${paths.length} strokes: ${Math.round(ms)} ms`)
  assert.equal(found.filter((index) => index >= text.length).length, 60)
  assert.equal(found.filter((index) => index < text.length).length, 0)
  assert.ok(ms < 1_000, `${Math.round(ms)} ms`)
})
// Pages without a usable text height. The old code never ends on some, so they run in a process that can be stopped.
const { scenes } = await import('./lib/ink-ruled-pages.mjs')
const ruled = await Promise.all(Object.keys(scenes).map((name) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(appRoot, 'scripts/lib/ink-ruled-pages.mjs'), source, name], { timeout: 30_000 }, (error, _, stderr) => resolve({ name, error, stderr }))
})))
for (const { name, error, stderr } of ruled) {
  await check(`comes to an end and keeps every stroke: ${name}`, () => {
    assert.ok(!error?.killed, 'did not end within 30 s')
    assert.ok(!error, stderr.split('\n').slice(0, 8).join(' '))
  })
}
await check('the pages of the bench are grouped as before the limit on the text height', () => {
  const groups = pages.map((page) => [page.id, runtime.app.groupInkLines(page.strokes, page.width, page.height).map((line) => line.strokes)])
  const digest = createHash('sha256').update(JSON.stringify(groups)).digest('hex')
  if (process.env.INK_GROUPS_DIGEST) console.log(`     ${digest}`)
  assert.equal(digest, '84d910fbfbb34469db06a6c0066842f23dbcc3355a7378781c0c94f447b68894')
})
await check('a page with 500 dots converts', () => {
  const page = pages.find((entry) => entry.id === 'tune-german-0')
  let seed = 7
  const next = () => { seed = (seed * 16_807) % 2_147_483_647; return seed / 2_147_483_647 }
  const dots = Array.from({ length: 500 }, () => { const [x, y] = [next(), next()]; return { ...page.strokes[0], points: [{ x, y, t: 0, pressure: 0.5 }, { x: x + next() * 0.003, y: y + next() * 0.002, t: 5, pressure: 0.5 }] } })
  const strokes = [...page.strokes, ...dots]
  assert.equal(runtime.app.groupInkLines(strokes, page.width, page.height).flatMap((line) => line.strokes).length, strokes.length)
})
runtime.stop()
process.exit(failed ? 1 : 0)
