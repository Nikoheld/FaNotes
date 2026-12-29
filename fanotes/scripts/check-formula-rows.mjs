// The optional formula model in the page conversion, with a stand-in for the model: which rows it is asked for, when its answer
// is taken, and that nothing changes without it. Uses the shipped word model.
//   node scripts/check-formula-rows.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'
import { schoolPages } from './lib/school-bench-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))
const runtime = await startInkRecognition({ source: appRoot, entry: `export { recognizeInk, resetInkRecognitionForTests } from './src/lib/inkRecognition'
export { formulaChars, formulaPicture, joinedParts, rowParts } from './src/lib/inkFormulaModel'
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
    ['a = b \\mid \\cdot 2', 'a = b | ·2'], ['3 \\times 4', '3×4'], ['x + 2 \\times d', 'x + 2xd'], ['\\times + 1', 'x + 1'], ['s . ^ { 2 } = 1 . 5', 's² = 1.5'],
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
const school = schoolPages('tune', ink).find((page) => /derivation/u.test(page.id))
const words = benchPages('tune', ink, fixture('ink-recognition-cases.json')).find((page) => page.id === 'tune-german-0')
let asked = 0
const model = (installed, reading) => {
  asked = 0
  globalThis.fanotes.formulaRowModel = async () => ({ installed })
  globalThis.fanotes.recognizeFormulaRow = async ({ input }) => {
    asked += 1
    assert.ok(input instanceof Float32Array && input.length === 384 * 384)
    return reading()
  }
}
/** Read anew; `kept`: with the readings of earlier conversions. */
const read = async (page, { kept = false, ...options } = {}) => {
  if (!kept) app.resetInkRecognitionForTests()
  const { timings, ...result } = await app.recognizeInk(page.strokes, page.language, page.width, page.height, { threads: 2, formulaModel: true, ...options })
  void timings
  return result
}
const before = JSON.stringify(school.strokes)
delete globalThis.fanotes.formulaRowModel
const today = await read(school, { formulaModel: false })
const formulas = today.lines.filter((line) => line.formula)

await check('without the model the page reads exactly as before', async () => {
  assert.ok(formulas.length >= 4, `${formulas.length} formula rows`)
  assert.deepEqual(await read(school), today)
  model(false, () => assert.fail('asked although it is not installed'))
  assert.deepEqual(await read(school), today)
  model(true, () => ({ tokens: tokens('x = 1') }))
  assert.deepEqual(await read(school, { formulaModel: false }), today)
  assert.equal(asked, 0)
})
await check('the model reads the formula rows and only those', async () => {
  model(true, () => ({ tokens: tokens('x = \\frac { 1 } { 2 }', 0.5) }))
  const result = await read(school)
  assert.equal(asked, formulas.length)
  result.lines.forEach((line, at) => {
    if (!today.lines[at].formula) assert.deepEqual(line, today.lines[at])
    else {
      assert.deepEqual([line.strokeIndexes, line.bbox], [today.lines[at].strokeIndexes, today.lines[at].bbox])
      // A row whose reading has a clear word keeps it.
      if (line.text !== today.lines[at].text) assert.deepEqual([line.text, line.confidence, line.characters[0].confidence], ['x = 1/2', 50, 50])
    }
  })
  assert.ok(result.lines.filter((line) => line.text === 'x = 1/2').length >= 4)
  await read(school, { kept: true })
  assert.equal(asked, formulas.length, 'the second conversion of the same ink takes the readings kept')
  await read(words)
  assert.equal(asked, formulas.length, 'a page of words asks nothing')
})
await check('the number and the bar of a row are not asked for and stay', async () => {
  const page = schoolPages('tune', ink).find((entry) => entry.id === 'tune-exercise-c')
  model(false, () => null)
  const own = (await read(page)).lines.filter((line) => line.formula && /^\(\d\).*\|/u.test(line.text))
  assert.ok(own.length, 'a numbered row with a bar')
  model(true, () => ({ tokens: tokens('x = 1') }))
  const result = await read(page)
  for (const line of own) assert.equal(result.lines.find((entry) => entry.strokeIndexes.join() === line.strokeIndexes.join()).text, `${line.text.slice(0, 3)} x = 1 | ·2`)
})
await check('an incomplete answer keeps the reading of today', async () => {
  model(true, () => ({ tokens: tokens('\\frac { 1 }') }))
  assert.deepEqual(await read(school), today)
  assert.equal(asked, formulas.length)
})
await check('a model that fails is asked once per page, today\'s reading stays, and the next conversion tries again', async () => {
  const warn = console.warn
  console.warn = () => undefined
  model(true, () => { throw new Error('Zeitlimit') })
  assert.deepEqual(await read(school), today)
  assert.equal(asked, 1)
  console.warn = warn
  model(true, () => ({ tokens: tokens('x = 1') }))
  await read(school, { kept: true })
  assert.ok(asked >= 1, 'the row that failed was kept')
})
await check('cancelling while the model reads ends the conversion', async () => {
  let cancelled = false
  model(true, () => { cancelled = true; return { tokens: tokens('x = 1') } })
  await assert.rejects(read(school, { isCancelled: () => cancelled }))
  assert.equal(asked, 1)
})
await check('no stroke is changed', () => { assert.equal(JSON.stringify(school.strokes), before) })

runtime.stop()
console.log(failed ? `${failed} FAILED` : 'all passed')
process.exit(failed ? 1 : 0)
