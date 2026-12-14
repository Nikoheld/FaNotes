// Ink recognition evaluation: CER, WER, search top-1 hit rate and latency per category.
//
// Runs the app's own desktop pipeline: `recognizeInk` (src/lib/inkRecognition.ts) is bundled with
// esbuild and executed in Node with `window.fanotes.recognizeInkLine` backed by the committed native
// `fanotes-ocr` sidecar, exactly as Electron's ink-ocr.cjs drives it. The language models and the
// spelling lists are loaded through the app's own loaders. Nothing leaves the machine.
//
// Test set:
//  - scripts/fixtures/ink-eval-set.json: synthetic ink written by the desktop text-to-handwriting
//    engine (school script, print and joined) with slant, wavy/drifting baselines, size changes,
//    delayed dots/umlaut marks, reversed stroke order and split strokes; plus inline and 2-D math.
//  - scripts/fixtures/ink-recognition-cases.json: the real IAM-OnDB line and traced ScaDS German
//    lines (category `real`).
//
//   npm run eval:ink-recognition                     # report + threshold check
//   FANOTES_INK_EVAL_ONLY=cursive,math npm run eval:ink-recognition
//   FANOTES_INK_EVAL_OUT=/path/report.json npm run eval:ink-recognition
//   FANOTES_INK_EVAL_NO_THRESHOLDS=1 ...             # report only (baseline runs)
//   FANOTES_INK_EVAL_BEAUTIFY=subtle|medium|strong ... # recognise the ink after the handwriting beautifier (text categories only)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createNativeOcrHost } = require('../electron/native-ocr.cjs')

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const publicRoot = path.join(appRoot, 'public')
const inkDir = path.join(publicRoot, 'ocr', 'fanotes-ink')
const only = new Set((process.env.FANOTES_INK_EVAL_ONLY ?? '').split(',').filter(Boolean))
const thresholdsFile = path.join(appRoot, 'scripts', 'fixtures', 'ink-eval-thresholds.json')

// ---- Bundle the harness (the app modules) -------------------------------------------------------
const esbuild = await import('esbuild')
const workDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-ink-eval-'))
const bundlePath = path.join(workDir, 'harness.mjs')
await esbuild.build({
  entryPoints: [path.join(appRoot, 'scripts', 'fixtures', 'ink-eval-harness.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  outfile: bundlePath,
  logLevel: 'error',
  loader: { '.json': 'json' },
  mainFields: ['module', 'main'],
})

// ---- Browser globals the app modules use ---------------------------------------------------------
const wasmPath = path.join(appRoot, 'src', 'lib', 'recogWasm', 'fanotes_recog_wasm_bg.wasm')
const fileFor = (href) => {
  const url = new URL(href)
  if (url.protocol !== 'file:') return null
  const file = fileURLToPath(url)
  // The bundle lives in a temp dir: point the wasm glue at the committed binary.
  if (file.endsWith('fanotes_recog_wasm_bg.wasm')) return wasmPath
  return file
}
globalThis.fetch = async (input) => {
  const href = typeof input === 'string' ? input : input.href ?? input.url
  const file = fileFor(href)
  if (!file || !fs.existsSync(file)) return new Response(null, { status: 404 })
  const bytes = fs.readFileSync(file)
  return new Response(bytes, { status: 200, headers: { 'content-type': file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } })
}
const host = createNativeOcrHost({
  executable: path.join(appRoot, 'native-ocr', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'fanotes-ocr.exe' : 'fanotes-ocr'),
  runtime: path.join(appRoot, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3', process.platform, process.arch, process.platform === 'win32' ? 'onnxruntime.dll' : process.platform === 'darwin' ? 'libonnxruntime.1.21.0.dylib' : 'libonnxruntime.so.1'),
  model: (() => {
    const manifest = JSON.parse(fs.readFileSync(path.join(inkDir, 'manifest.json'), 'utf8'))
    return { path: path.join(inkDir, manifest.models.desktop.file), size: manifest.models.desktop.size, sha256: manifest.models.desktop.sha256 }
  })(),
  modelHeight: 64,
  inputName: 'image',
  outputName: 'logits',
  minWidth: 16,
})
let inferenceCalls = 0
globalThis.document = {
  baseURI: pathToFileURL(publicRoot + path.sep).href,
  documentElement: { dataset: { fanotesOcrThreads: '4' } },
}
globalThis.window = globalThis
const harness = await import(pathToFileURL(bundlePath).href)
globalThis.fanotes = {
  platform: 'web',
  loadSpellingResources: harness.loadBrowserSpellingResources,
  loadSpellingWordCandidates: harness.loadBrowserSpellingWordCandidates,
  recognizeInkLine: async (request) => {
    inferenceCalls += 1
    const result = await host.recognize({ input: request.input, width: request.width, height: request.height, threads: request.threads ?? 4 })
    return { logits: result.probabilities, dims: result.dims, engine: 'fanotes-ink' }
  },
}

// ---- Metrics -------------------------------------------------------------------------------------
const editDistance = (first, second) => {
  const a = Array.from(first)
  const b = Array.from(second)
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1])))
    previous = current
  }
  return previous[b.length]
}
// Line breaks count as spaces: segmentation errors show up in the line-count column.
const flat = (value) => value.normalize('NFC').replace(/\s+/gu, ' ').trim()
const words = (value) => flat(value).split(' ').filter(Boolean)
/** Search folding: case, ß/ss and the outer punctuation do not matter to a note search. */
const searchFold = (word) => word.normalize('NFC').toLocaleLowerCase('de-CH').replace(/ß/gu, 'ss').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
const queriesFor = (truth) => [...new Set(words(truth).map(searchFold).filter((word) => /\p{L}/u.test(word) && word.length >= 4))]

// ---- Cases ---------------------------------------------------------------------------------------
const set = JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', 'ink-eval-set.json'), 'utf8'))
const real = JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', 'ink-recognition-cases.json'), 'utf8'))
const cases = []
for (const entry of set.cases) {
  const truth = entry.truth ?? entry.text
  const make = () => harness.synthesizeCase(entry.text, entry.style)
  if (entry.personalVocabulary) {
    // The same ink before and after its words entered the personal vocabulary (what a corrected
    // conversion records): measures that corrections are remembered.
    cases.push({ id: `${entry.id}-before`, category: `${entry.category}-before`, language: entry.language, truth, make })
    cases.push({ id: entry.id, category: entry.category, language: entry.language, truth, make, vocabulary: entry.personalVocabulary })
    continue
  }
  cases.push({ id: entry.id, category: entry.category, language: entry.language, truth, make })
}
for (const entry of real) {
  cases.push({
    id: entry.name,
    category: 'real',
    language: entry.language,
    truth: entry.truth,
    make: () => ({
      strokes: entry.strokes.map((points, index) => ({ id: `real-${index}`, color: '#111', width: 2, points: points.map(([x, y], t) => ({ x, y, t: t * 8 })) })),
      width: entry.sourceWidth,
      height: entry.sourceHeight,
    }),
  })
}
const selected = only.size ? cases.filter((entry) => only.has(entry.category.replace(/-before$/u, '')) || only.has(entry.id)) : cases

// Formula decision on fixed readings (the review cases of ordinary notes, and real formula readings).
for (const text of ['Am 12.3. um 14/15 Uhr', 'Tag 1/30', 'Bus 31 + 32', 'Mo 8-12 / Di 13', 'MO8^12/Di 13', 'Um 07:45 Uhr']) {
  assert.equal(harness.inkFormulaReading(text), false, `not a formula: ${text}`)
}
for (const text of ['x = (5 + 3) / 2', '2xt 3=1', 'E=mcz', '3 + 4 × 5', '100 = 4 = 25']) {
  assert.equal(harness.inkFormulaReading(text), true, `a formula: ${text}`)
}
{
  // A `1` (a hyphen merged into it) or a digit followed by more digits is never an exponent.
  const boxes = [0, 0, 10, 20, 10, 0, 20, 20, 20, 0, 30, 20, 30, 0, 40, 8, 40, 0, 50, 20]
  assert.equal(harness.raisedExponentIndexes(['M', 'o', '8', '1', '2'], boxes).size, 0)
  assert.equal(harness.raisedExponentIndexes(['a', 'b', 'c', '2', '1'], boxes).size, 0)
  assert.deepEqual([...harness.raisedExponentIndexes(['a', 'b', 'c', '2', ' '], boxes)], [[3, '²']])
}

// Warm up the sidecar and the language models outside the timings.
{
  const warm = harness.synthesizeCase('Warm', {})
  await harness.recognizeInk(warm.strokes, 'de', warm.width, warm.height)
  await harness.recognizeInk(warm.strokes, 'en', warm.width, warm.height)
}

/** The same ink after the handwriting beautifier. The real lines get a page size at which their letters are ~3.5 mm tall. */
const beautifyMode = process.env.FANOTES_INK_EVAL_BEAUTIFY
const beautified = (ink, category) => {
  if (!beautifyMode || /^math|^not-formula/u.test(category)) return ink
  let pageWidth = ink.width
  let pageHeight = ink.height
  if (category === 'real') {
    const heights = ink.strokes.map((stroke) => {
      const ys = stroke.points.map((p) => p.y * ink.height)
      return Math.max(...ys) - Math.min(...ys)
    }).sort((a, b) => a - b)
    const typical = heights[heights.length >> 1] || 1
    const lambda = (typical * 210) / (3.5 * ink.width)
    pageWidth = ink.width * lambda
    pageHeight = ink.height * lambda
  }
  const result = harness.beautifyInk(
    ink.strokes.map((stroke) => ({ points: stroke.points, pressureEnabled: false, purpose: 'handwriting', brush: 'fineliner' })),
    { pageWidth, pageHeight, strength: beautifyMode, paperStep: null },
  )
  console.error(`beautify ${category}: ${result.changed}/${ink.strokes.length} strokes changed`)
  return { ...ink, strokes: ink.strokes.map((stroke, index) => (result.points[index] ? { ...stroke, points: result.points[index] } : stroke)) }
}

const rows = []
for (const entry of selected) {
  const ink = beautified(entry.make(), entry.category)
  if (entry.vocabulary) harness.setInkPersonalVocabulary(entry.language, entry.vocabulary)
  const calls = inferenceCalls
  const started = performance.now()
  const result = await harness.recognizeInk(ink.strokes, entry.language, ink.width, ink.height, { debug: Boolean(process.env.FANOTES_INK_EVAL_VERBOSE) })
  const elapsed = performance.now() - started
  if (entry.vocabulary) harness.setInkPersonalVocabulary(entry.language, [])
  const text = result.text
  const truthLines = entry.truth.split('\n').length
  rows.push({
    id: entry.id,
    category: entry.category,
    truth: entry.truth,
    text,
    charErrors: editDistance(flat(text), flat(entry.truth)),
    chars: Array.from(flat(entry.truth)).length,
    wordErrors: editDistance(words(text), words(entry.truth)),
    words: words(entry.truth).length,
    lines: result.lines.length,
    truthLines,
    ms: elapsed,
    msPerLine: elapsed / Math.max(1, result.lines.length),
    inferences: inferenceCalls - calls,
    confidence: result.confidence,
  })
  if (process.env.FANOTES_INK_EVAL_DUMP) {
    // Line images the model saw, as PGM (white ink on black is the model's convention).
    result.lines.forEach((line, index) => {
      const image = line.debug?.image
      if (!image) return
      const bytes = Buffer.alloc(image.width * image.height)
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.max(0, Math.min(255, Math.round(image.pixels[i] * 255)))
      fs.writeFileSync(path.join(process.env.FANOTES_INK_EVAL_DUMP, `${entry.id}-${index}.pgm`), Buffer.concat([Buffer.from(`P5 ${image.width} ${image.height} 255\n`), bytes]))
    })
  }
  if (process.env.FANOTES_INK_EVAL_VERBOSE) console.log(`${entry.id}\t${JSON.stringify(entry.truth)}\t${JSON.stringify(text)}\tgreedy=${JSON.stringify(result.lines.map((line) => line.debug?.greedyText ?? line.greedyText).join(' | '))}`)
}
host.stop?.()

// Search: every truth word (≥4 letters) is a query over all recognized transcripts (folded exact
// word match, the score is the number of matching words). A hit is the right note ranked first:
// it matches, and no note whose true text lacks the word scores as high.
const transcripts = rows.map((row) => words(row.text).map(searchFold))
const truths = rows.map((row) => new Set(words(row.truth).map(searchFold)))
const searchRows = []
rows.forEach((row, index) => {
  for (const query of queriesFor(row.truth)) {
    const scores = transcripts.map((tokens) => tokens.filter((token) => token === query).length)
    const hit = scores[index] > 0 && scores.every((score, other) => truths[other].has(query) || score < scores[index])
    searchRows.push({ category: row.category, hit })
  }
})

const summarize = (subset, searches) => {
  const chars = subset.reduce((sum, row) => sum + row.chars, 0)
  const wordCount = subset.reduce((sum, row) => sum + row.words, 0)
  const lineCount = subset.reduce((sum, row) => sum + row.lines, 0)
  return {
    cases: subset.length,
    cer: +(100 * subset.reduce((sum, row) => sum + row.charErrors, 0) / Math.max(1, chars)).toFixed(2),
    wer: +(100 * subset.reduce((sum, row) => sum + row.wordErrors, 0) / Math.max(1, wordCount)).toFixed(2),
    exact: subset.filter((row) => flat(row.text) === flat(row.truth)).length,
    lineCountOk: subset.filter((row) => row.lines === row.truthLines).length,
    search: searches.length ? +(100 * searches.filter((row) => row.hit).length / searches.length).toFixed(1) : null,
    msPerLine: +(subset.reduce((sum, row) => sum + row.ms, 0) / Math.max(1, lineCount)).toFixed(1),
    inferencesPerLine: +(subset.reduce((sum, row) => sum + row.inferences, 0) / Math.max(1, lineCount)).toFixed(2),
  }
}
const categories = [...new Set(selected.map((entry) => entry.category))]
const report = {
  categories: Object.fromEntries(categories.map((category) => [category, summarize(
    rows.filter((row) => row.category === category),
    searchRows.filter((row) => row.category === category),
  )])),
  overall: summarize(rows.filter((row) => !/^math-2d$|-before$/u.test(row.category)), searchRows.filter((row) => !/^math-2d$|-before$/u.test(row.category))),
  rows: rows.map(({ id, category, truth, text, charErrors, lines, truthLines, ms }) => ({ id, category, truth, text, charErrors, lines, truthLines, ms: Math.round(ms) })),
}

const pad = (value, width) => String(value).padStart(width)
console.log(`${'category'.padEnd(16)}${pad('cases', 6)}${pad('CER%', 8)}${pad('WER%', 8)}${pad('exact', 7)}${pad('lines', 7)}${pad('search%', 9)}${pad('ms/line', 9)}${pad('inf/line', 9)}`)
for (const [name, value] of [...Object.entries(report.categories), ['overall*', report.overall]]) {
  console.log(`${name.padEnd(16)}${pad(value.cases, 6)}${pad(value.cer, 8)}${pad(value.wer, 8)}${pad(value.exact, 7)}${pad(value.lineCountOk, 7)}${pad(value.search ?? '-', 9)}${pad(value.msPerLine, 9)}${pad(value.inferencesPerLine, 9)}`)
}
console.log('* overall excludes math-2d (glyphs outside the line model alphabet) and personal-before (the same ink without the personal vocabulary)')
if (process.env.FANOTES_INK_EVAL_OUT) fs.writeFileSync(process.env.FANOTES_INK_EVAL_OUT, `${JSON.stringify(report, null, 1)}\n`)
fs.rmSync(workDir, { recursive: true, force: true })

// ---- Thresholds (regression gate) ----------------------------------------------------------------
if (!process.env.FANOTES_INK_EVAL_NO_THRESHOLDS && !only.size) {
  const thresholds = JSON.parse(fs.readFileSync(thresholdsFile, 'utf8'))
  const failures = []
  for (const [category, limit] of Object.entries(thresholds.categories)) {
    const value = report.categories[category]
    assert.ok(value, `category ${category} missing from the evaluation`)
    if (limit.maxCer !== undefined && value.cer > limit.maxCer) failures.push(`${category}: CER ${value.cer} > ${limit.maxCer}`)
    if (limit.maxWer !== undefined && value.wer > limit.maxWer) failures.push(`${category}: WER ${value.wer} > ${limit.maxWer}`)
    if (limit.minSearch !== undefined && value.search !== null && value.search < limit.minSearch) failures.push(`${category}: search ${value.search} < ${limit.minSearch}`)
    if (limit.minLineCountOk !== undefined && value.lineCountOk < limit.minLineCountOk) failures.push(`${category}: line count ok ${value.lineCountOk} < ${limit.minLineCountOk}`)
  }
  if (thresholds.maxInferencesPerLine !== undefined && report.overall.inferencesPerLine > thresholds.maxInferencesPerLine) {
    failures.push(`inferences per line ${report.overall.inferencesPerLine} > ${thresholds.maxInferencesPerLine}`)
  }
  for (const row of rows.filter((entry) => entry.category === 'not-formula')) {
    if (row.text.includes('^')) failures.push(`${row.id}: ordinary note read with an exponent: ${JSON.stringify(row.text)}`)
  }
  if (failures.length) {
    console.error(`Ink recognition regressed:\n  ${failures.join('\n  ')}`)
    process.exit(1)
  }
  console.log('Ink recognition evaluation within thresholds.')
}
process.exit(0)
