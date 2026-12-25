// A page that was read is not read again for one more line (FN-14): lines already read are taken from memory when the page
// grew, when its typical line height changed, and when nothing could be read in them. What comes from memory is what a fresh
// reading of the same page gives, at the same place. Runs the app's reader with the shipped model in Node.
//   node scripts/check-ink-line-memory.mjs [--source <another fanotes folder>]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages, Page } from './lib/recognition-bench-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = process.argv.indexOf('--source')
const source = at < 0 ? appRoot : path.resolve(process.argv[at + 1])
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))
const entry = "export { recognizeInk } from './src/lib/inkRecognition'\nexport { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from './src/lib/spellingResources'"
const runtime = await startInkRecognition({ source, entry })
const fresh = await startInkRecognition({ source, entry })
const ink = fixture('recognition-bench-ink.json')
const page = benchPages('tune', ink, fixture('ink-recognition-cases.json')).find(({ id }) => id === 'tune-german-0')

let failed = 0
const check = async (name, run) => {
  try { console.log(`ok   ${name} (${await run()})`) } catch (error) { failed += 1; console.log(`FAIL ${name}: ${error.message.split('\n').slice(0, 4).join(' ')}`) }
}
const read = (from, strokes, width, height) => from.app.recognizeInk(strokes, 'de', width, height, { readEverything: true })
/** The same ink on a page of another size: every stored share changes, no pixel does. `down`: the ink lies that much lower. */
const onPage = (strokes, width, height, down = 0) => strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: (point.x * page.width) / width, y: (point.y * page.height + down) / height })) }))
const newLines = (result) => result.lines.length - (result.timings.cachedLines ?? 0)
const same = (result, wanted) => {
  assert.deepEqual(result.lines.map(({ text }) => text), wanted.lines.map(({ text }) => text), 'the same text as a fresh reading')
  result.lines.forEach((line, index) => {
    const boxes = [line.bbox, ...line.characters.map(({ bbox }) => bbox)]
    const others = [wanted.lines[index].bbox, ...wanted.lines[index].characters.map(({ bbox }) => bbox)]
    boxes.forEach((box, n) => box?.forEach((value, k) => assert.ok(Math.abs(value - others[n][k]) < 0.002, `line ${index}: a box at ${value} instead of ${others[n][k]}`)))
  })
}
const lineAt = (y, size) => { const extra = new Page(5); extra.write(Object.values(ink.writers)[0], 'neu', { x: 90, y, size }); return extra.done('extra', 'text', 'de') }

try {
  const first = await read(runtime, page.strokes, page.width, page.height)
  const count = first.lines.length
  await check('the first reading reads every line', () => { assert.ok(count >= 5 && newLines(first) === count); return `${count} lines` })

  await check('a page that grew is not read again', async () => {
    const result = await read(runtime, onPage(page.strokes, 1213, 1777), 1213, 1777)
    assert.ok(newLines(result) === 0, `${newLines(result)} of ${count} lines read again`)
    return '0 lines'
  })
  await check('nor is one that grew at the top', async () => {
    const strokes = onPage(page.strokes, page.width, page.height + 137, 137)
    const result = await read(runtime, strokes, page.width, page.height + 137)
    assert.ok(newLines(result) === 0, `${newLines(result)} of ${count} lines read again`)
    same(result, await read(fresh, strokes, page.width, page.height + 137))
    return '0 lines, text and places as in a fresh reading'
  })
  await check('new lines that change the typical line height read only themselves', async () => {
    const height = page.height + 900
    const strokes = onPage(page.strokes, page.width, height)
    for (let n = 0; n < 3; n += 1) {
      const extra = lineAt(400, 30 + n * 6)
      strokes.push(...extra.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: (point.x * extra.width) / page.width, y: (point.y * extra.height - 400 + page.height + 150 + n * 250) / height })) })))
    }
    const result = await read(runtime, strokes, page.width, height)
    assert.ok(Math.abs(result.referenceHeight - first.referenceHeight) > 0.02, `the height stayed ${result.referenceHeight}`)
    assert.ok(newLines(result) <= 4, `${newLines(result)} of ${result.lines.length} lines read again`)
    same(result, await read(fresh, strokes, page.width, height))
    return `${newLines(result)} of ${result.lines.length}; height ${first.referenceHeight.toFixed(2)} -> ${result.referenceHeight.toFixed(2)}`
  })
  await check('ink without any text is tried once', async () => {
    const mark = (points) => [{ ...page.strokes[0], points: points.map(([x, y], k) => ({ ...page.strokes[0].points[0], x: x / page.width, y: y / page.height, t: k * 8 })) }]
    const tries = [[[400, 500], [400.5, 500.4]], [[400, 500], [403, 502], [401, 504], [400, 500]], Array.from({ length: 60 }, (_, k) => [400 + k * 5, 500 + Math.sin(k) * 1.5]), Array.from({ length: 40 }, (_, k) => [400, 480 + k * 2]), Array.from({ length: 90 }, (_, k) => [400 + Math.cos(k / 7) * k, 500 + Math.sin(k / 7) * k])].map(mark)
    let dash
    let once
    for (dash of tries) { once = await read(runtime, dash, page.width, page.height); if (!once.lines.length && once.timings.inferCalls > 0) break }
    assert.equal(once.lines.length, 0, 'none of the marks is without text')
    assert.ok(once.timings.inferCalls > 0, 'the first try asks the model')
    const again = await read(runtime, dash, page.width, page.height)
    assert.equal(again.timings.inferCalls, 0, `${again.timings.inferCalls} more tries`)
    return `${once.timings.inferCalls} readings the first time, then none`
  })
} finally {
  runtime.stop()
  fresh.stop()
}
console.log(failed ? `ink-line-memory: ${failed} failed` : 'ink-line-memory: ok')
process.exit(failed ? 1 : 0)
