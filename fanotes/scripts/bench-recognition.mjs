// The handwriting recognition benchmark: whole pages through the app's own page conversion path.
//
//   npm run bench:recognition                          both sets, every number
//   npm run bench:recognition -- --set tune            one set (tune | held | fixtures | school-tune | school-held)
//   npm run bench:recognition -- --grouping            line grouping only, no model (seconds)
//   npm run bench:recognition -- --source ../other/fanotes --out before.json     another checkout, for before/after runs
//   npm run bench:recognition -- --check               fails when a limit in recognition-bench-limits.json is broken
//
// Reported per kind of page: character and word error rate, lines whose strokes are exactly the strokes of one true line,
// model runs per line, time per line, longest block of the event loop, peak memory of this process and of the sidecar.
// `tune` may be used while changing the engine. `held` shares no writer, sentence or traced line with it: measure, do not tune.
// A crossed-out word belongs to its line, whether it is read or left out. Lines with one are also scored apart from the others:
// `CER% no strikes` counts only the lines without, so a cautious strike rule cannot hide a line that reads worse.
// `school-tune` and `school-held` are pages of text and maths with columns, boxes and figures (see school-bench-pages.mjs).
// Spaces beside the signs of a formula do not count there: `x+1` and `x + 1` are the same reading.
// Character errors are counted per page against the reading order; text read out of a drawing counts as errors.
// Time is only comparable between runs taken in turn on one machine; model runs and model columns do not depend on its load.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { editDistance, startInkRecognition } from './lib/ink-recognition-runtime.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'
import { schoolPages } from './lib/school-bench-pages.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? null : args[at + 1] }
const flag = (name) => args.includes(`--${name}`)
const source = path.resolve(option('source') ?? appRoot)
const groupingOnly = flag('grouping')
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', name), 'utf8'))

const traced = fixture('ink-recognition-cases.json')
const ink = fixture('recognition-bench-ink.json')
const sets = (option('set') ?? (groupingOnly ? 'tune,held' : 'tune,held,fixtures,school-tune,school-held')).split(',')
const fixturePages = () => traced.map((entry) => ({
  id: entry.name, kind: 'fixture', language: entry.language, width: entry.sourceWidth, height: entry.sourceHeight, truth: entry.truth, lines: [entry.truth],
  strokeLines: entry.strokes.map(() => 0),
  strokes: entry.strokes.map((points, index) => ({ id: `f-${index}`, color: '#111', width: 2, points: points.map(([x, y], t) => ({ x, y, t: t * 8 })) })),
}))
const only = option('only')
const pages = sets.flatMap((set) => (set === 'fixtures' ? fixturePages() : set.startsWith('school-') ? schoolPages(set.slice(7), ink) : benchPages(set, ink, traced)).map((page) => ({ ...page, set })))
  .filter((page) => !only || page.id.includes(only) || page.kind === only)

const runtime = await startInkRecognition({
  source,
  entry: `export { recognizeInk, groupInkLines } from './src/lib/inkRecognition'
export { loadRecogWasm } from './src/lib/recogCore'
export { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from './src/lib/spellingResources'`,
})
const { app, stats } = runtime

const flat = (value) => value.normalize('NFC').replace(/\s+/gu, ' ').trim()
/** Without the spaces beside the signs of a formula. */
const tight = (value) => flat(value).replace(/ ?([-+=±·×÷/|√()²³]) ?/gu, '$1')
/** True lines that one recognized line covers exactly, and recognized lines that mix or split true lines. */
const lineScore = (page, groups) => {
  const size = new Map()
  const counted = (index) => !page.struck?.[index]
  page.strokeLines.forEach((line, index) => { if (line >= 0 && counted(index)) size.set(line, (size.get(line) ?? 0) + 1) })
  let exact = 0
  let mixed = 0
  for (const strokes of groups) {
    const counts = new Map()
    for (const index of strokes.filter(counted)) counts.set(page.strokeLines[index], (counts.get(page.strokeLines[index]) ?? 0) + 1)
    if (!counts.size) continue
    if (counts.size > 1) mixed += 1
    else {
      const [line, count] = [...counts][0]
      if (line >= 0 && size.get(line) === count) exact += 1
    }
  }
  return { exact, mixed, total: size.size, groups: groups.length }
}
/** Errors of the lines without a crossed-out word and of the lines with one. A recognized line counts for the true line most of its strokes are from. */
const strikeScore = (page, lines, even) => {
  const text = page.lines.map(() => [])
  for (const line of lines) {
    const counts = new Map()
    for (const index of line.strokeIndexes) if (page.strokeLines[index] >= 0) counts.set(page.strokeLines[index], (counts.get(page.strokeLines[index]) ?? 0) + 1)
    const owner = [...counts].sort((first, second) => second[1] - first[1])[0]?.[0]
    if (owner !== undefined) text[owner].push(line)
  }
  const struck = new Set(page.strokeLines.filter((_, index) => page.struck?.[index]))
  const score = { plainErrors: 0, plainChars: 0, struckErrors: 0, struckChars: 0 }
  page.lines.forEach((truth, index) => {
    const kind = struck.has(index) ? 'struck' : 'plain'
    const read = even(text[index].map((line) => line.text).join(' '))
    score[`${kind}Errors`] += editDistance([...read], [...even(truth)])
    score[`${kind}Chars`] += [...even(truth)].length
  })
  return score
}
const peakRss = (pid) => {
  try { return Number(/VmHWM:\s+(\d+)/u.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024 } catch { return 0 }
}

await app.loadRecogWasm()
if (!groupingOnly) {
  // Loading (wasm, language models, word lists, the model itself) is measured apart from the pages.
  const first = pages[0]
  const started = performance.now()
  const warm = first.strokes.filter((_, index) => first.strokeLines[index] === 0)
  for (const language of ['de', 'en']) await app.recognizeInk(warm, language, first.width, first.height, { threads: 2 })
  console.log(`first use (models, word lists): ${Math.round(performance.now() - started)} ms`)
}

const rows = []
for (const page of pages) {
  if (groupingOnly) {
    const groups = app.groupInkLines(page.strokes, page.width, page.height).map((line) => line.strokes)
    rows.push({ id: page.id, set: page.set, kind: page.kind, ...lineScore(page, groups) })
    if (flag('verbose')) console.log(page.id, JSON.stringify(rows.at(-1)))
    continue
  }
  const before = { ...stats }
  // The event loop is asked for a turn all the time; the longest wait is the longest block of the thread.
  let block = 0
  let last = performance.now()
  let ticking = true
  const tick = () => {
    const now = performance.now()
    block = Math.max(block, now - last)
    last = now
    if (ticking) setImmediate(tick)
  }
  setImmediate(tick)
  const started = performance.now()
  const result = await app.recognizeInk(page.strokes, page.language, page.width, page.height, { cooperative: true, threads: 2 })
  const ms = performance.now() - started
  ticking = false
  const even = page.set.startsWith('school-') ? tight : flat
  const [read, truth] = [even(result.text), even(page.truth)]
  rows.push({
    id: page.id, set: page.set, kind: page.kind, truth: page.truth, text: result.text, confidence: result.confidence,
    charErrors: editDistance([...read], [...truth]), chars: [...truth].length,
    wordErrors: editDistance(read.split(' '), truth.split(' ')), words: truth.split(' ').length,
    ...lineScore(page, result.lines.map((line) => line.strokeIndexes)),
    ...strikeScore(page, result.lines, even),
    runs: stats.runs - before.runs, columns: stats.columns - before.columns, inferenceMs: stats.inferenceMs - before.inferenceMs, ms, block,
  })
  if (flag('verbose')) console.log(`${page.id}\n  true ${JSON.stringify(page.truth)}\n  read ${JSON.stringify(result.text)}`)
}
const memory = { processMb: Math.round(peakRss(process.pid)), sidecarMb: Math.round(peakRss(runtime.host.pid)) }
runtime.stop()

const sum = (list, key) => list.reduce((total, row) => total + (row[key] ?? 0), 0)
const summary = (list) => ({
  pages: list.length,
  cer: +(100 * sum(list, 'charErrors') / Math.max(1, sum(list, 'chars'))).toFixed(2),
  wer: +(100 * sum(list, 'wordErrors') / Math.max(1, sum(list, 'words'))).toFixed(2),
  cerPlain: +(100 * sum(list, 'plainErrors') / Math.max(1, sum(list, 'plainChars'))).toFixed(2),
  cerStruck: +(100 * sum(list, 'struckErrors') / Math.max(1, sum(list, 'struckChars'))).toFixed(2),
  linesExact: +(100 * sum(list, 'exact') / Math.max(1, sum(list, 'total'))).toFixed(1),
  mixedLines: sum(list, 'mixed'),
  runsPerLine: +(sum(list, 'runs') / Math.max(1, sum(list, 'total'))).toFixed(2),
  columnsPerLine: Math.round(sum(list, 'columns') / Math.max(1, sum(list, 'total'))),
  msPerLine: +(sum(list, 'ms') / Math.max(1, sum(list, 'total'))).toFixed(1),
  blockMs: Math.round(Math.max(0, ...list.map((row) => row.block ?? 0))),
})
const report = { source, memory, sets: {} }
const pad = (value, width) => String(value).padStart(width)
for (const set of sets) {
  const mine = rows.filter((row) => row.set === set)
  if (!mine.length) continue
  report.sets[set] = { all: summary(mine), kinds: Object.fromEntries([...new Set(mine.map((row) => row.kind))].map((kind) => [kind, summary(mine.filter((row) => row.kind === kind))])) }
  console.log(`\n${set.padEnd(16)}${pad('pages', 6)}${pad('CER%', 8)}${pad('WER%', 8)}${pad('lines%', 8)}${pad('mixed', 7)}${pad('runs/l', 8)}${pad('cols/l', 8)}${pad('ms/l', 8)}${pad('block', 7)}`)
  for (const [name, value] of [...Object.entries(report.sets[set].kinds), ['ALL', report.sets[set].all]]) {
    console.log(`${name.padEnd(16)}${pad(value.pages, 6)}${pad(value.cer, 8)}${pad(value.wer, 8)}${pad(value.linesExact, 8)}${pad(value.mixedLines, 7)}${pad(value.runsPerLine, 8)}${pad(value.columnsPerLine, 8)}${pad(value.msPerLine, 8)}${pad(value.blockMs, 7)}`)
  }
}
if (!groupingOnly) {
  console.log('\nCER per line     without strikes  with a crossed-out word')
  for (const [set, { all }] of Object.entries(report.sets)) console.log(`${set.padEnd(16)}${pad(all.cerPlain, 15)}${pad(all.cerStruck, 25)}`)
}
if (!groupingOnly) console.log(`\npeak memory: this process ${memory.processMb} MB, sidecar ${memory.sidecarMb} MB`)
report.rows = rows
if (option('out')) fs.writeFileSync(path.resolve(option('out')), `${JSON.stringify(report, null, 1)}\n`)

if (flag('check')) {
  const limits = fixture('recognition-bench-limits.json')
  const failures = []
  for (const [set, limit] of Object.entries(limits.sets)) {
    const value = report.sets[set]?.all
    if (!value) { failures.push(`${set}: not measured`); continue }
    if (!groupingOnly && value.cer > limit.maxCer) failures.push(`${set}: CER ${value.cer} > ${limit.maxCer}`)
    if (!groupingOnly && limit.maxCerWithoutStrikes && value.cerPlain > limit.maxCerWithoutStrikes) failures.push(`${set}: CER of lines without a crossed-out word ${value.cerPlain} > ${limit.maxCerWithoutStrikes}`)
    if (!groupingOnly && value.wer > limit.maxWer) failures.push(`${set}: WER ${value.wer} > ${limit.maxWer}`)
    if (!groupingOnly && value.runsPerLine > limit.maxRunsPerLine) failures.push(`${set}: model runs per line ${value.runsPerLine} > ${limit.maxRunsPerLine}`)
    if (value.linesExact < limit.minLinesExact) failures.push(`${set}: lines grouped exactly ${value.linesExact} < ${limit.minLinesExact}`)
  }
  if (failures.length) { console.error(`Recognition regressed:\n  ${failures.join('\n  ')}`); process.exit(1) }
  console.log('Recognition benchmark within its limits.')
}
process.exit(0)
