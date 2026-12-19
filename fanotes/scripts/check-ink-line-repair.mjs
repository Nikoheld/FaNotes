// Text lines on the pages that used to be grouped wrongly: tight lines, a large heading, a drawing beside the text, lines
// written in many small pieces. Uses the app's grouping (wasm + src/lib/inkLineRepair.ts) and no model, so it takes seconds.
//   node scripts/check-ink-line-repair.mjs [--source <another fanotes folder>]
// Fail-before: with --source pointing at a checkout without the repair, the first four checks fail. At fca564266 the grids drawn after the words and the shared cross strokes fail.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'
import { markedPages } from './lib/ink-marks-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = process.argv.indexOf('--source')
const source = at < 0 ? appRoot : path.resolve(process.argv[at + 1])
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))
const knows = (word) => fs.readFileSync(path.join(source, 'src', 'lib', 'inkRecognition.ts'), 'utf8').includes(word)
const hasMerge = fs.existsSync(path.join(source, 'src', 'lib', 'readingMerge.ts'))
const hasPicked = fs.existsSync(path.join(source, 'src', 'lib', 'pickedCharacter.ts'))
const runtime = await startInkRecognition({ source, entry: `export { groupInkLines${['withoutCrossedOut', 'inkLinesToRead'].filter((name) => knows(`export const ${name}`)).map((name) => `, ${name}`).join('')} } from './src/lib/inkRecognition'
${hasMerge ? "export { mergeReading } from './src/lib/readingMerge'" : ''}${hasPicked ? "\nexport { placePickedCharacter } from './src/lib/pickedCharacter'" : ''}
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
      for (const own of ['GROSS', 'zwei neue', `${words[typed]}!`]) {
        const mine = words.map((word, index) => (index === typed ? own : word))
        const [shown, everything] = [words.join(' '), withStruck(words)]
        assert.equal(merge(shown, everything, shown), everything)
        assert.equal(merge(shown, everything, mine.join(' ')), withStruck(mine), `read ${struck} too, "${own}" at ${typed}`)
        assert.equal(merge(everything, shown, withStruck(mine)), mine.join(' '), `left out ${struck} again, "${own}" at ${typed}`)
      }
    }
  }
  assert.equal(merge('war warm', 'war kalt warm', 'war kalt WARM'), 'war kalt WARM', 'the user had typed the crossed-out word in')
  assert.equal(merge('war warm', 'war kalt warm', 'war! warm'), 'war! kalt warm')
  assert.equal(merge('das das Haus', 'das Haus', 'das Das Haus'), null, 'which of two equal words was it? the typed text stays')
  assert.equal(merge('war breit warm', 'war warm', 'war BREIT warm'), null, 'the crossed-out word itself was corrected: it stays')
})
await check('typing, undoing, reading too and leaving out in any order loses no typed text and doubles no word', () => {
  const merge = runtime.app.mergeReading
  let seed = 7
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const pick = (list) => list[Math.floor(random() * list.length)]
  const textOf = (lines, all) => lines.map((line) => line.filter((word) => all || !word.struck).map((word) => word.text).join(' ')).filter(Boolean).join('\n')
  const count = (text, word) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((entry) => entry === word).length
  let [taps, refused] = [0, 0]
  for (let round = 0; round < 4000; round += 1) {
    const lines = Array.from({ length: 1 + Math.floor(random() * 3) }, () => Array.from({ length: 2 + Math.floor(random() * 4) }, () => ({ text: pick(['das', 'war', 'war', 'warm', 'der', 'Fluss', 'und']), struck: false })))
    for (let k = 0; k < 2; k += 1) { const line = pick(lines); line.splice(pick([0, line.length, 1]), 0, { text: pick(['kalt', 'breit', 'war', 'das']), struck: true }) }
    const tags = []
    const undo = []
    let all = false
    let reading = textOf(lines, all)
    let shown = reading
    for (let step = 0; step < 7; step += 1) {
      const act = random()
      if (act < 0.45) {
        undo.push(shown)
        const parts = shown.split(/(\s+)/u)
        const at = Math.floor(random() * ((parts.length + 1) / 2)) * 2
        const tag = `T${step}x`
        parts[at] = pick([tag, tag, `${parts[at]}${tag}`, `${tag}${parts[at]}`, `${parts[at]} ${tag}`, `${tag} ${parts[at]}`])
        shown = parts.join('')
        tags.push(tag)
      } else if (act < 0.55 && undo.length) shown = undo.pop()
      else if (act < 0.62) pick(lines).push({ text: `neu${step}`, struck: false })
      else {
        const next = textOf(lines, !all)
        const merged = merge(reading, next, shown)
        taps += 1
        if (merged === null) { refused += 1; continue }
        const story = JSON.stringify({ reading, next, shown, merged })
        for (const tag of tags) assert.equal(merged.split(tag).length, shown.split(tag).length, `typed text ${tag}: ${story}`)
        for (const word of new Set(merged.match(/[\p{L}\p{N}]+/gu) ?? [])) {
          assert.ok(count(merged, word) <= count(shown, word) + Math.max(0, count(next, word) - count(reading, word)), `"${word}" twice: ${story}`)
        }
        undo.push(shown)
        ;[shown, reading, all] = [merged, next, !all]
      }
    }
  }
  assert.ok(refused < taps * 0.15, `${refused} of ${taps} refused`)
  console.log(`     ${taps} presses, the typed text stayed alone in ${refused} (the same place was changed)`)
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
