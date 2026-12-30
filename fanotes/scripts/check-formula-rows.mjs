// The optional formula model in the page conversion, with a stand-in for the model: which rows it is asked for, when its answer
// is taken, and that nothing changes without it. Uses the shipped word model.
//   node scripts/check-formula-rows.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'
import { rowPage, schoolPages } from './lib/school-bench-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))
// The same ink is read many times: the word model answers it once.
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-formula-rows-'))
const runtime = await startInkRecognition({ source: appRoot, cacheDir, entry: `export { recognizeInk, forgetInkReadingsForTests } from './src/lib/inkRecognition'
export { formulaChars, formulaPicture, joinedParts, likeInk, notForModel, rowParts } from './src/lib/inkFormulaModel'
export { loadRecogWasm } from './src/lib/recogCore'
export { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from './src/lib/spellingResources'` })
const { app } = runtime
await app.loadRecogWasm()

let failed = 0
const check = async (name, run) => {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}: ${error.message.split('\n').slice(0, 8).join(' ')}`)
  }
}
/** As the tokenizer cuts: a blank before each piece, the name of a command apart from its backslash. */
const tokens = (latex, confidence = 0.9) => (latex.match(/\\|[A-Za-z]{2,}|\S/gu) ?? []).map((text) => ({ text: ` ${text}`, confidence, other: { text: ' 7', confidence: 0.05 } }))
const text = (latex) => app.formulaChars(tokens(latex))?.map((entry) => entry.char).join('') ?? null

await check('LaTeX becomes the text the app writes for formulas', () => {
  for (const [latex, expected] of [
    ['\\frac { 1 2 } { v + 3 }', '12/(v + 3)'], ['\\sqrt { p ^ { 2 } - 9 }', '√(p² - 9)'], ['x ^ 2 = 9', 'x² = 9'], ['x _ { 1 } = - 4', 'x1 = -4'],
    ['n = \\frac { 8 \\pm \\sqrt { 6 4 - 4 q } } { 2 }', 'n = (8 ± √(64 - 4q))/2'], ['2 ^ { n + 1 }', '2^(n + 1)'], ['\\left ( a + b \\right ) \\cdot 2', '(a + b)·2'],
    ['a = b \\mid \\cdot 2', 'a = b | ·2'],
    // More than one factor over or under a bar, in a root or an exponent needs brackets; one that has them gets none.
    ['\\frac { 1 } { 2 x }', '1/(2x)'], ['\\frac { 2 x } { 3 }', '(2x)/3'], ['\\frac { x ^ { 2 } } { 1 2 }', 'x²/12'], ['\\frac { a } { ( x + 1 ) }', 'a/(x + 1)'], ['\\frac { a } { ( x ) ( y ) }', 'a/((x)(y))'],
    ['\\sqrt { 2 x }', '√(2x)'], ['e ^ { 2 x }', 'e^(2x)'], ['\\frac { 1 . 5 } { 2 }', '1.5/2'], ['3 \\times 4', '3×4'], ['x = 2 \\times 3', 'x = 2×3'], ['x + 2 \\times d', 'x + 2×d'], ['\\times + 1', 'x + 1'], ['s . ^ { 2 } = 1 . 5', 's² = 1.5'],
  ]) assert.equal(text(latex), expected, latex)
})
await check('an answer that is no complete formula is refused', () => {
  for (const latex of ['', '\\frac { 1 } { x', '\\frac { 1 }', 'x } + 1', '( x + 1', 'x ) + 1', '\\bar { x }', '\\begin { matrix }', '\\sqrt { }', 'x ^', '\\frac { } { 2 }']) assert.equal(text(latex), null, latex)
})
await check('every sign carries how sure the model was', () => {
  const read = app.formulaChars([{ text: ' x', confidence: 0.4, other: { text: ' y', confidence: 0.3 } }, { text: ' ^', confidence: 0.9 }, { text: ' {', confidence: 0.9 }, { text: ' 2', confidence: 0.6, other: { text: ' 3', confidence: 0.2 } }, { text: ' }', confidence: 0.9 }])
  assert.deepEqual(read, [{ char: 'x', confidence: 0.4, alternatives: [{ char: 'y', confidence: 0.3 }] }, { char: '²', confidence: 0.6, alternatives: [{ char: '³', confidence: 0.2 }] }])
})
await check('a row is cut at its number and at the bar before an operation', () => {
  const cut = (own) => app.rowParts(Array.from(own)).map(({ from, to, read }) => `${read ? '' : '!'}${Array.from(own).slice(from, to).join('')}`)
  assert.deepEqual(cut('(4)x = 1/2 | ·2'), ['!(4)', 'x = 1/2 ', '!|', ' ·2'])
  assert.deepEqual(cut('b) x = 7'), ['!b)', ' x = 7'])
  for (const own of ['x = (4)', '(x)² = 4', '(a)·b = 4', '(x + 1) = 4', '(4) = x', '|x| = 4', '|', 'y = 16 + |²']) assert.ok(cut(own).length === 1, own)
  const chars = (value) => Array.from(value).map((char) => ({ char, confidence: 0.9, alternatives: [] }))
  assert.equal(app.joinedParts(['(4)', 'x = 1/2', '|', '.2'].map(chars)).map((entry) => entry.char).join(''), '(4) x = 1/2 | ·2')
})
await check('the picture is a square with dark ink on white, and empty ink has none', () => {
  const picture = app.formulaPicture([[{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 50, y: 40 }]])
  assert.equal(picture.length, 384 * 384)
  assert.ok(picture.every((value) => value >= -1 && value <= 1) && picture[0] === 1 && picture.some((value) => value < -0.9))
  assert.equal(app.formulaPicture([]), null)
  assert.equal(app.formulaPicture([[{ x: Number.NaN, y: 1 }]]), null)
})

const ink = fixture('recognition-bench-ink.json')
const school = schoolPages('tune', ink).find((page) => page.id === 'tune-derivation-d')
/** What stands in its rows, from top to bottom. */
const STEPS = ['2 A = g ^ { 2 } + 4 g + c ^ { 2 }', '2 A = ( g + 2 ) ^ { 2 } - 4 + c ^ { 2 }', '( g + 2 ) ^ { 2 } = 2 A + 4 - c ^ { 2 }', 'g ^ { 2 } + 4 g + c ^ { 2 } - 2 A = 0', 'g = \\frac { - 4 \\pm \\sqrt { 1 6 - 4 ( c ^ { 2 } - 2 A ) } } { 2 }']
const steps = (confidence) => ({ tokens: tokens(STEPS[(asked - 1) % STEPS.length], confidence) })
const words = benchPages('tune', ink, fixture('ink-recognition-cases.json')).find((page) => page.id === 'tune-german-0')
let asked = 0
const model = (installed, reading) => {
  asked = 0
  globalThis.fanotes.formulaRowModel = async () => ({ installed })
  globalThis.fanotes.recognizeFormulaRow = async ({ input }) => {
    asked += 1
    assert.ok(input instanceof Float32Array && input.length === 384 * 384)
    return reading(asked)
  }
}
/** Read anew; `kept`: with the readings of earlier conversions. */
const read = async (page, { kept = false, ...options } = {}) => {
  if (!kept) app.forgetInkReadingsForTests()
  const { timings, ...result } = await app.recognizeInk(page.strokes, page.language, page.width, page.height, { threads: 2, formulaModel: true, ...options })
  void timings
  return result
}
const before = JSON.stringify(school.strokes)
delete globalThis.fanotes.formulaRowModel
const today = await read(school, { formulaModel: false })
const formulas = today.lines.filter((line) => line.formula)

await check('without the model the page reads exactly as before', async () => {
  assert.equal(formulas.length, STEPS.length)
  assert.deepEqual(await read(school), today)
  model(false, () => assert.fail('asked although it is not installed'))
  assert.deepEqual(await read(school), today)
  model(true, () => ({ tokens: tokens('x = 1') }))
  assert.deepEqual(await read(school, { formulaModel: false }), today)
  assert.equal(asked, 0)
})
await check('the model reads the formula rows and only those', async () => {
  model(true, () => steps(0.85))
  const result = await read(school)
  assert.equal(asked, formulas.length)
  let row = 0
  result.lines.forEach((line, at) => {
    if (!today.lines[at].formula) { assert.deepEqual(line, today.lines[at]); return }
    assert.deepEqual([line.strokeIndexes, line.bbox], [today.lines[at].strokeIndexes, today.lines[at].bbox])
    assert.deepEqual([line.text, line.confidence, line.characters[0].confidence], [text(STEPS[row]), 85, 85])
    row += 1
  })
  await read(school, { kept: true })
  assert.equal(asked, formulas.length, 'the second conversion of the same ink takes the readings kept')
  await read(words)
  assert.equal(asked, formulas.length, 'a page of words asks nothing')
})
await check('the number and the bar of a row are not asked for and stay', async () => {
  const page = schoolPages('tune', ink).find((entry) => entry.id === 'tune-exercise-e')
  model(false, () => null)
  const own = (await read(page)).lines.filter((line) => line.formula && /^\(\d\).*\|/u.test(line.text))
  assert.ok(own.length, 'a numbered row with a bar')
  model(true, () => ({ tokens: tokens('\\frac { 1 2 } { v - 3 } - \\frac { 1 2 } { v + 3 } = \\frac { 1 } { 2 }') }))
  const result = await read(page)
  for (const line of own) assert.equal(result.lines.find((entry) => entry.strokeIndexes.join() === line.strokeIndexes.join()).text, `${line.text.slice(0, 3)} 12/(v - 3) - 12/(v + 3) = 1/2 | ·2`)
})
await check('an answer that has less than the ink is not taken, the right one is', async () => {
  const half = { over: ['1'], under: ['2'] }
  const cases = [
    [['x = -12'], 'x = - 1 2', ['x =', 'x = 1 2', 'x = - 1', 'x - 1 2', '- 1 2']],
    [['x = ', { root: ['9'] }], 'x = \\sqrt { 9 }', ['x = 9', '\\sqrt { 9 }']],
    [[half, ' = 0.5'], '\\frac { 1 } { 2 } = 0 . 5', ['1 /', '\\frac { 1 } { 2 }', '\\frac { 1 } { 2 } = 0', '\\frac { 1 } { 2 } = 5']],
    [['x = 200 - 3y'], 'x = 2 0 0 - 3 y', ['x = 2 0 0', 'x = 2 0 - 3 y', 'x = 2 0 0 3 y', 'x = 2 0 0 -']],
    [['x^2 - 5x + 6 = 0'], 'x ^ { 2 } - 5 x + 6 = 0', ['x ^ { 2 } - 5 x = 0', 'x - 5 x + 6 = 0', 'x ^ { 2 } - 5 x + 6']],
    // Never for the model: a unit, a percentage, a date, two tasks in one row, a table.
    [['x = 12 cm'], null, ['x = 2', 'x = 1 2']], [['20% = 0.2'], null, ['2', '2 0 = 0 . 2']], [['12.05.2026'], null, ['1 2']],
    [['(a) x=2 (b) y=3'], null, ['( a ) x = 2', 'x = 2']], [['1 | 200 | 300'], null, ['1', '1 2 0 0 3 0 0']],
  ]
  let taken = 0
  for (const [writer, hasty] of [['trn_UJI_W01', 0], ['trn_UPV_W17', 0.8]]) {
    for (const [parts, right, wrong] of cases) {
      const page = { ...rowPage(parts, ink.writers[writer], { hasty, seed: 7 }), language: 'de' }
      model(false, () => null)
      const own = (await read(page)).text
      for (const latex of wrong) {
        model(true, () => ({ tokens: tokens(latex) }))
        assert.equal((await read(page)).text, own, `${latex} for ${JSON.stringify(parts)} by ${writer}`)
      }
      if (!right) continue
      model(true, () => ({ tokens: tokens(right, 0.01) }))
      assert.equal((await read(page)).text, own, 'a guess')
      model(true, () => ({ tokens: tokens(right) }))
      taken += Number((await read(page)).text === text(right))
    }
  }
  assert.ok(taken >= 7, `${taken} of 10 right answers taken`)
})
await check('dates, percentages, units, tables and two tasks in a row are not for the model, formulas are', () => {
  for (const own of ['12.05.2026', 'am 3.4.', '20% = 0.2', 'x = 12 cm', 'v = 50 km/h', '1 | 200 | 300', '(a) x = 2 (b) y = 3', 'a) 3 b) 4']) assert.ok(app.notForModel(own), own)
  for (const own of ['x = 1.5', 'x = 2m + 3g', '2A = g² + 4g', 'a = b | ·2', '(x + 3) (x - 3) = 0', '(4) x = 7', 'c = 3 (a + b)']) assert.ok(!app.notForModel(own), own)
})
await check('large or small and x or a cross follow the ink', () => {
  const chars = (value) => Array.from(value).map((char) => ({ char, confidence: 0.9, alternatives: [] }))
  const like = (answer, own, small = []) => app.likeInk(chars(answer), Array.from(own).map((char, at) => ({ char, small: small.includes(at) }))).map((entry) => entry.char).join('')
  assert.equal(like('3X + 5 = 2O', '3x + s = 20'), '3x + 5 = 2O')
  assert.equal(like('2×d + 1', '2xd + 1'), '2xd + 1')
  assert.equal(like('2×3', '2·3'), '2×3')
  assert.equal(like('V = 1', 'r = 1', [0]), 'v = 1')
  assert.equal(like('V = 1', 'r = 1'), 'V = 1')
})
await check('an incomplete answer keeps the reading of today', async () => {
  model(true, () => ({ tokens: tokens('\\frac { 1 }') }))
  assert.deepEqual(await read(school), today)
  assert.equal(asked, formulas.length)
})
await check('a model that fails is asked once per page; today\'s readings stay, and the next conversion asks for all of them', async () => {
  const warn = console.warn
  console.warn = () => undefined
  model(true, () => { throw new Error('Zeitlimit') })
  assert.deepEqual(await read(school), today)
  assert.equal(asked, 1)
  console.warn = warn
  model(true, () => steps(0.9))
  const result = await read(school, { kept: true })
  assert.equal(asked, formulas.length)
  assert.deepEqual(result.lines.filter((line) => line.formula).map((line) => line.text), STEPS.map(text))
})
await check('cancelling while the model reads ends the conversion, also in the last row', async () => {
  for (const row of [1, formulas.length]) {
    let cancelled = false
    model(true, (at) => { cancelled = at === row; return steps(0.9) })
    await assert.rejects(read(school, { isCancelled: () => cancelled }))
    assert.equal(asked, row)
  }
})
await check('no stroke is changed', () => { assert.equal(JSON.stringify(school.strokes), before) })

runtime.stop()
fs.rmSync(cacheDir, { recursive: true, force: true })
console.log(failed ? `${failed} FAILED` : 'all passed')
process.exit(failed ? 1 : 0)
