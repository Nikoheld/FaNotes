// Handwriting recognition as the tablet app runs it: its recognition page in a real browser, the shipped model behind it.
//
//   npm run check:tablet-recognition                              left-out words, taught words and lines, their copy
//   … -- --only left-out | taught                                 one half of that
//   npm run check:tablet-recognition -- --bench [--set tune]      the pages of `bench:recognition` with the desktop's limits
//   npm run check:tablet-recognition -- --bench --desktop a.json  and the very same text as that run of the desktop (`--out`)
//
// The model runs in the desktop's native program: the tablet's ARM build of ONNX Runtime, its speed and its memory need a tablet.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { editDistance } from './lib/ink-recognition-runtime.mjs'
import { BENCH_WRITERS, benchPages, Page } from './lib/recognition-bench-pages.mjs'
import { schoolPages } from './lib/school-bench-pages.mjs'
import { startTabletHost } from './lib/tablet-recognition-host.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? null : args[at + 1] }
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
const ink = fixture('recognition-bench-ink.json')
const flat = (value) => value.normalize('NFC').replace(/\s+/gu, ' ').trim()

const host = await startTabletHost()
const convert = (page, extra = {}) => host.ask('recognize', {
  strokes: page.strokes, width: page.width, height: page.height, language: page.language, neural: true, mode: 'text', lastMode: 'text', ...extra,
})
/** The page as the search reads it. */
const readPage = (page) => host.ask('readPage', { strokes: page.strokes, width: page.width, height: page.height, language: page.language, neural: true })

/** Spaces beside signs of formulas do not count, as in bench-recognition.mjs. */
const tight = (value) => flat(value).replace(/ ?([-+=±·×÷/|√()²³]) ?/gu, '$1')

const bench = async () => {
  const traced = fixture('ink-recognition-cases.json')
  const limits = fixture('recognition-bench-limits.json').sets
  const desktop = option('desktop') && new Map(JSON.parse(fs.readFileSync(option('desktop'), 'utf8')).rows.map((row) => [`${row.set}/${row.id}`, row.text]))
  const failures = []
  for (const set of option('set')?.split(',') ?? ['tune', 'held', 'fixtures', 'school-tune', 'school-held']) {
    const pages = set.startsWith('school-') ? schoolPages(set.slice(7), ink) : set !== 'fixtures' ? benchPages(set, ink, traced) : traced.map((entry) => ({
      id: entry.name, language: entry.language, width: entry.sourceWidth, height: entry.sourceHeight, truth: entry.truth, strokeLines: entry.strokes.map(() => 0),
      strokes: entry.strokes.map((points, index) => ({ id: `f-${index}`, color: '#111', width: 2, points: points.map(([x, y], t) => ({ x, y, t: t * 8 })) })),
    }))
    const sum = { charErrors: 0, chars: 0, wordErrors: 0, words: 0, lines: 0, runs: host.stats.runs, other: 0 }
    for (const page of pages) {
      const { value, engine } = await convert(page)
      assert.equal(engine, 'fanotes-ink', page.id)
      const even = set.startsWith('school-') ? tight : flat
      const [read, truth] = [even(value), even(page.truth)]
      sum.charErrors += editDistance([...read], [...truth])
      sum.chars += [...truth].length
      sum.wordErrors += editDistance(read.split(' '), truth.split(' '))
      sum.words += truth.split(' ').length
      sum.lines += new Set(page.strokeLines.filter((line, index) => line >= 0 && !page.struck?.[index])).size
      const same = desktop && desktop.get(`${set}/${page.id}`)
      if (desktop && same !== value) {
        sum.other += 1
        failures.push(`${set}/${page.id}: the desktop reads ${JSON.stringify(same)}, the tablet ${JSON.stringify(value)}`)
      }
    }
    const cer = +(100 * sum.charErrors / sum.chars).toFixed(2)
    const wer = +(100 * sum.wordErrors / sum.words).toFixed(2)
    const runs = +((host.stats.runs - sum.runs) / sum.lines).toFixed(2)
    console.log(`${set}: ${pages.length} pages, CER ${cer} % (limit ${limits[set].maxCer}), WER ${wer} % (${limits[set].maxWer}), model runs per line ${runs} (${limits[set].maxRunsPerLine})${desktop ? `, other text than the desktop on ${sum.other}` : ''}`)
    if (cer > limits[set].maxCer || wer > limits[set].maxWer || runs > limits[set].maxRunsPerLine) failures.push(`${set}: over its limits`)
  }
  assert.deepEqual(failures, [])
}

const writerPage = (text, seed, writer = BENCH_WRITERS.tune[0]) => {
  const page = new Page(seed)
  page.write(ink.writers[writer], text, { x: 0, y: 0, size: 20 })
  const points = page.strokes.flatMap((stroke) => stroke.points)
  const [left, top] = [Math.min(...points.map((point) => point.x)), Math.min(...points.map((point) => point.y))]
  const [width, height] = [Math.max(...points.map((point) => point.x)) - left, Math.max(...points.map((point) => point.y)) - top]
  const scale = Math.min(1_120 / width, 150 / height)
  let t = 5_000
  const strokes = page.strokes.map((stroke) => ({
    baseWidth: 3, pressureEnabled: true,
    points: stroke.points.map((point) => ({ x: (40 + (point.x - left) * scale) / 1_200, y: (45 + (point.y - top) * scale) / 240, t: t += 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
  }))
  return { strokes, width: 1_200, height: 240, language: 'de' }
}

const leftOutInk = async () => {
  // What is crossed out is left out and said, and comes back without touching a correction.
  const struck = benchPages('tune', ink, fixture('ink-recognition-cases.json')).filter((page) => page.struck?.some(Boolean))
  let page = null
  let first = null
  for (page of struck) {
    first = await convert(page)
    if (first.leftOut.words) break
  }
  assert.ok(first.leftOut.words > 0, 'a crossed-out word is left out')
  assert.ok(Array.isArray(first.leftOut.drawing))
  const place = first.value.search(/\S+\s*$/u)
  const corrected = `${first.value.slice(0, place)}Korrigiert`
  const both = await convert(page, { include: { words: true, drawing: false, shown: first.value, edited: corrected } })
  const words = (text) => text.split(/\s+/u).filter(Boolean).length
  assert.ok(words(both.value) > words(first.value), `${both.value} has more words than ${first.value}`)
  assert.ok(both.edited.includes('Korrigiert') && words(both.edited) === words(both.value), both.edited)
  const again = await convert(page, { include: { words: false, drawing: false, shown: both.value, edited: both.edited } })
  assert.equal(again.edited, corrected, 'left out again: the text is the corrected one')
  // In automatic mode too: the card holds a text already, so the glyph recognizer has no say.
  const automatic = await convert(page, { mode: 'auto', include: { words: true, drawing: false, shown: first.value, edited: corrected } })
  assert.equal(automatic.edited, both.edited)
  // Text for a caller that cannot say it: everything is read.
  assert.equal((await convert(page, { include: { words: true, drawing: true } })).leftOut.words, 0)

  // The search reads the page too, with everything on it and on one core; a conversion after it reads as before.
  const threads = host.stats.threads.length
  const search = await readPage(page)
  assert.ok(search.whole && search.page.length > 0)
  assert.ok(words(search.page.map((line) => line.text).join(' ')) > words(first.value), 'crossed-out words are found by the search')
  assert.deepEqual([...new Set(host.stats.threads.slice(threads))].filter((count) => count !== 1), [], 'one core')
  assert.deepEqual(await convert(page), first)

  // A dot, a dash or a line: it is in the text or it is named, so "Ersetzen" never takes ink away that is nowhere.
  // They stand well below the words; a line close to them is an underline and belongs to them.
  const upper = writerPage('Morgen kein Turnen', 3)
  const plain = { ...upper, height: 720, strokes: upper.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, y: point.y / 3 })) })) }
  const alone = await convert(plain)
  assert.deepEqual([alone.value, alone.leftOut.drawing], ['Morgen kein Turnen', []])
  let named = 0
  for (const [name, x, y, length] of [['dot', 0.5, 0.8, 0.001], ['short dash', 0.5, 0.8, 0.012], ['dash', 0.05, 0.8, 0.04], ['line', 0.05, 0.8, 0.85]]) {
    const extra = { baseWidth: 3, pressureEnabled: true, points: Array.from({ length: 20 }, (_, at) => ({ x: x + at * length / 20, y, t: 90_000 + at * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }
    const marked = { ...plain, strokes: [...plain.strokes, extra] }
    for (const include of [undefined, { words: true, drawing: true }]) {
      const answer = await convert(marked, { include })
      const left = answer.leftOut.drawing.includes(plain.strokes.length)
      if (left) named += 1
      assert.ok(left || answer.value !== alone.value, `${name}: neither in ${JSON.stringify(answer.value)} nor left out`)
      assert.ok(answer.leftOut.drawing.every((at) => at === plain.strokes.length), `${name}: the words are read`)
    }
  }
  assert.ok(named > 0, 'some of them give no text')

}

const taught = async () => {
  // A word the user accepted is known at the next reading.
  const [word, seed, writer] = TAUGHT_WORD
  const strange = writerPage(word, seed, BENCH_WRITERS.tune[writer])
  const unknown = (await convert(strange)).value
  assert.notEqual(unknown, word, 'the word is not in the dictionary')
  assert.equal(await host.ask('learnWords', { text: word, language: 'de' }), true)
  assert.equal((await convert(strange)).value, word, `read as ${unknown} before it was taught`)
  assert.deepEqual((await readPage(strange)).page.map((line) => line.text), [word], 'the search knows it too')
  await host.ask('useTaught', { enabled: false })
  assert.equal((await convert(strange)).value, unknown, 'switched off')
  await host.ask('useTaught', { enabled: true })

  // Teaching a line: questions store nothing; a learned line can be taken back.
  const start = await host.ask('teachState')
  assert.deepEqual([start.lines, start.last, start.next.de], [0, null, 0])
  const text = start.prompts.de[0]
  const teach = (written, shown, seedOf, anyway = 'no') => host.ask('teach', { ...writerPage(written, seedOf), neural: true, text: shown, anyway })
  const part = await teach(text.split(' ').slice(0, 3).join(' '), text, 1)
  assert.equal(part.kind, 'part')
  assert.match(part.missing, /bequem/u)
  assert.equal((await teach('Morgen kein Turnen', text, 2)).kind, 'other-text')
  assert.deepEqual(await host.ask('teachState'), start)
  assert.equal((await teach(text, text, 1)).kind, 'learned')
  const one = await host.ask('teachState')
  assert.deepEqual([one.lines, one.last.text, one.next.de], [1, text, 1])
  assert.ok(one.words > start.words)
  assert.equal((await teach(start.prompts.de[1], start.prompts.de[1], 3)).kind, 'learned')
  assert.deepEqual(await host.ask('undoTeach'), { text: start.prompts.de[1], language: 'de' })
  assert.deepEqual(await host.ask('teachState'), one)
  // Enough lines for the desktop to fit itself to the writer: the tablet does not start that.
  for (let index = 1; index < 9; index += 1) await teach(start.prompts.de[index], start.prompts.de[index], index + 3, 'yes')
  assert.equal(await host.page.evaluate(() => window.__delays.includes(20_000)), false, 'no fit is planned')
  const nine = await host.ask('teachState')
  assert.equal(nine.lines, 9)

  // The page goes after idle minutes, and Android may clear its database: the app's copy fills it again.
  await host.open()
  assert.deepEqual(await host.ask('teachState'), nine)
  console.log(`copy of ${nine.lines} lines and ${nine.words} words: ${host.file.taught.length} characters`)
  assert.ok(host.file.taught.length / nine.lines < 40_000)
  await host.clearDatabase()
  await host.open()
  assert.deepEqual(await host.ask('teachState'), nine)
  assert.equal((await convert(strange)).value, word, 'the taught word came back')
  await host.ask('useTaught', { enabled: false })
  await host.clearDatabase()
  await host.open()
  assert.equal((await host.ask('teachState')).enabled, false, 'switched off stays switched off')
  await host.ask('useTaught', { enabled: true })
  // A copy that cannot be read is not replaced by an empty one.
  await host.clearDatabase()
  const copy = host.file.taught
  host.file.taught = '{"format":"fanotes-taught-v9"}'
  await host.open()
  await host.ask('learnWords', { text: 'Hallo', language: 'de' })
  assert.equal(host.file.taught, '{"format":"fanotes-taught-v9"}')
  // Nor one the app cannot read just now; when it can again, both are there.
  host.file.taught = 'unreadable'
  await host.open()
  await host.ask('learnWords', { text: 'Quarzuhr', language: 'de' })
  assert.equal(host.file.taught, 'unreadable')
  host.file.taught = copy
  await host.open()
  const joined = await host.ask('teachState')
  assert.equal(joined.lines, nine.lines)
  assert.ok(joined.words > nine.words, `${joined.words} words, ${nine.words} in the copy`)
  // Killed while the copy was put back, after the lines: the words follow at the next start.
  host.file.taught = copy
  await host.page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('fanotes-ink-personal')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const change = request.result.transaction('meta', 'readwrite')
      change.objectStore('meta').clear()
      change.oncomplete = () => { request.result.close(); resolve() }
    }
  }))
  await host.open()
  assert.deepEqual(await host.ask('teachState'), nine)
  // A damaged database is made anew from the copy: not at the first failure, which may be a passing one, and not without a copy.
  const damage = () => host.page.evaluate(() => new Promise((resolve, reject) => {
    const gone = indexedDB.deleteDatabase('fanotes-ink-personal')
    gone.onerror = () => reject(gone.error)
    gone.onsuccess = () => {
      const request = indexedDB.open('fanotes-ink-personal', 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => { request.result.close(); resolve() }
    }
  }))
  await damage()
  await host.restart()
  await assert.rejects(host.ask('teachState'))
  assert.ok((await convert(strange)).value, 'a conversion still works')
  await host.open()
  await assert.rejects(host.ask('teachState'), 'the same start of the app')
  host.file.taught = 'unreadable'
  await host.restart()
  await assert.rejects(host.ask('teachState'), 'no copy to make it from')
  host.file.taught = copy
  await host.restart()
  assert.deepEqual(await host.ask('teachState'), nine)
  // It opened since: the next failure is a first one again.
  await damage()
  await host.restart()
  await assert.rejects(host.ask('teachState'))
  await host.restart()
  assert.deepEqual(await host.ask('teachState'), nine)
  // Everything taken back is not an empty database: nothing returns from the copy.
  host.file.taught = copy
  await host.clearDatabase()
  await host.open()
  for (let left = nine.lines; left; left -= 1) assert.ok(await host.ask('undoTeach'))
  assert.equal(await host.ask('undoTeach'), null)
  host.file.taught = copy
  await host.open()
  assert.equal((await host.ask('teachState')).lines, 0)

  // Bounded: the newest lines stay.
  const bounded = await host.page.evaluate(async () => {
    const { packTaught, unpackTaught } = await import('/src/recognitionHost/taughtBackup.ts')
    const line = (id) => ({ id: `line-${id}`, text: `t${id}`, language: 'de', sourceWidth: 1_200, sourceHeight: 240, createdAt: String(id), strokes: [{ baseWidth: 3, pressureEnabled: true, points: Array.from({ length: 100 }, (_, at) => ({ x: at / 100, y: 0.123456, t: 9_000 + at, pressure: 0.51 })) }] })
    const text = packTaught(Array.from({ length: 50 }, (_, id) => line(id)), null, 20_000)
    const { bundle } = unpackTaught(text)
    return { size: text.length, ids: bundle.lines.map((entry) => entry.text), point: bundle.lines[0].strokes[0].points[1] }
  })
  assert.ok(bounded.size <= 20_000 && bounded.ids.length > 5 && bounded.ids.at(-1) === 't49', JSON.stringify(bounded))
  assert.deepEqual([bounded.point.x, bounded.point.y, bounded.point.t, bounded.point.pressure], [0.01, 0.12346, 1, 0.51])
}

/** A name no dictionary has, in ink that is read wrong without it. */
const TAUGHT_WORD = ['Imhasly', 1, 0]

try {
  if (args.includes('--bench')) await bench()
  else {
    if (option('only') !== 'taught') await leftOutInk()
    if (option('only') !== 'left-out') await taught()
  }
  assert.deepEqual(host.errors, [])
  console.log('check-tablet-recognition ok')
} finally {
  await host.stop()
}
