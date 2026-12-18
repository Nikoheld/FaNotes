// Text lines on the pages that used to be grouped wrongly: tight lines, a large heading, a drawing beside the text, lines
// written in many small pieces. Uses the app's grouping (wasm + src/lib/inkLineRepair.ts) and no model, so it takes seconds.
//   node scripts/check-ink-line-repair.mjs [--source <another fanotes folder>]
// Fail-before: with --source pointing at a checkout without the repair, the first four checks fail.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = process.argv.indexOf('--source')
const source = at < 0 ? appRoot : path.resolve(process.argv[at + 1])
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))
const runtime = await startInkRecognition({ source, entry: `export { groupInkLines } from './src/lib/inkRecognition'
export { loadRecogWasm } from './src/lib/recogCore'
import * as repair from './src/lib/inkLineRepair'
export { repair }`.split('\n').filter((line) => fs.existsSync(path.join(source, 'src', 'lib', 'inkLineRepair.ts')) || !/repair/u.test(line)).join('\n') })
await runtime.app.loadRecogWasm()

const pages = benchPages('tune', fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json'))
/** The true line numbers of every group, e.g. `0,1,2`; a group that mixes lines shows as `1+2`. */
const linesOf = (page) => runtime.app.groupInkLines(page.strokes, page.width, page.height)
  .map((line) => [...new Set(line.strokes.map((index) => page.strokeLines[index]))].sort((a, b) => a - b).join('+')).join(',')

let failed = 0
const check = (name, run) => {
  try {
    run()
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
check('tightly written lines stay apart', () => { expectLines('tune-dense-a'); expectLines('tune-dense-b') })
check('a large heading over small text is one line', () => { expectLines('tune-heading'); expectLines('tune-heading-note') })
check('a drawing joins no line and is not read', () => { expectLines('tune-beside-a'); expectLines('tune-beside-b') })
check('lines written in many pieces are whole', () => { expectLines('tune-traced-0'); expectLines('tune-traced-1') })
check('columns are read one after the other, a word list row by row', () => {
  for (const id of ['tune-columns-a', 'tune-columns-b', 'tune-table']) expectLines(id)
})
check('ordinary pages and slanted lines are unchanged', () => {
  for (const id of ['tune-german-0', 'tune-german-3', 'tune-formula-a', 'tune-rising', 'tune-falling', 'tune-small', 'tune-large']) expectLines(id)
})
check('every stroke of the writing is in exactly one line, and no stroke is changed', () => {
  for (const page of pages) {
    const before = JSON.stringify(page.strokes)
    const seen = runtime.app.groupInkLines(page.strokes, page.width, page.height).flatMap((line) => line.strokes)
    assert.equal(new Set(seen).size, seen.length, `${page.id}: a stroke is in two lines`)
    const missing = page.strokeLines.filter((line, index) => line >= 0 && !seen.includes(index)).length
    assert.equal(missing, 0, `${page.id}: ${missing} strokes of the writing are in no line`)
    assert.equal(JSON.stringify(page.strokes), before, `${page.id}: the ink changed`)
  }
})
check('crossed-out words are found, and bars, formulas and lists are not', () => {
  assert.ok(runtime.app.repair, 'this build does not know crossed-out words')
  for (const page of pages) {
    const words = page.id.startsWith('tune-crossed') ? page.lines.length : 0
    let found = 0
    for (const line of runtime.app.groupInkLines(page.strokes, page.width, page.height)) {
      const paths = line.strokes.map((index) => page.strokes[index].points.map((point) => ({ x: point.x * page.width, y: point.y * page.height })))
      const boxes = paths.map((path) => ({
        left: Math.min(...path.map((point) => point.x)), right: Math.max(...path.map((point) => point.x)),
        top: Math.min(...path.map((point) => point.y)), bottom: Math.max(...path.map((point) => point.y)),
      }))
      if (runtime.app.repair.crossedOutStrokes(paths, boxes, { ...line, strokes: line.strokes.map((_, index) => index) }).length) found += 1
    }
    assert.equal(found, words, `${page.id}: lines with a crossed-out word`)
  }
})
check('large writing alone on a page is writing, not a drawing', () => {
  const large = pages.find((page) => page.id === 'tune-heading')
  const only = large.strokes.filter((_, index) => large.strokeLines[index] === 0)
  assert.equal(runtime.app.groupInkLines(only, large.width, large.height).flatMap((line) => line.strokes).length, only.length)
})
check('2,000 strokes group within a second', () => {
  const page = pages.find((entry) => entry.id === 'tune-dense-a')
  const many = Array.from({ length: 13 }, (_, copy) => page.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, y: (point.y + copy * 0.12) / 1.7 })) }))).flat().slice(0, 2_000)
  const started = performance.now()
  runtime.app.groupInkLines(many, page.width, page.height * 1.7)
  const ms = performance.now() - started
  console.log(`     ${many.length} strokes: ${Math.round(ms)} ms`)
  assert.ok(ms < 1_000, `${Math.round(ms)} ms`)
})
runtime.stop()
process.exit(failed ? 1 : 0)
