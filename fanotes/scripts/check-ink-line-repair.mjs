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
export { loadRecogWasm } from './src/lib/recogCore'` })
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
check('ordinary pages, two columns and slanted lines are unchanged', () => {
  for (const id of ['tune-german-0', 'tune-german-3', 'tune-formula-a', 'tune-rising', 'tune-falling', 'tune-small', 'tune-large']) expectLines(id)
  // Rows of two columns are read left to right.
  assert.equal(linesOf(pages.find((page) => page.id === 'tune-columns-a')), '0,4,1,5,2,6,3,7')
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
