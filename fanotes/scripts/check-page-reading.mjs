// What the search knows about a handwritten page: corrected words win, the store answers only for the ink it was made from.
// The cases in fixtures/page-reading-cases.json are also run by PageReadingTest.kt.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const store = require('../electron/ink-readings.cjs')
const cases = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'page-reading-cases.json'), 'utf8'))
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ink-readings-'))
try {
  const reading = await server.ssrLoadModule('/src/lib/pageReading.ts')
  const margin = await server.ssrLoadModule('/src/lib/marginTranscript.ts')
  const update = await server.ssrLoadModule('/src/lib/transcriptUpdate.ts')
  const { inkReadingKey } = await server.ssrLoadModule('/src/lib/pageReadingKey.ts')
  assert.equal(store.SEARCH_READER_VERSION, reading.SEARCH_READER_VERSION, 'the store and the reader have the same version')
  for (const item of cases.merge) assert.equal(reading.mergeReadLines(item.existing, item.fresh, item.strokeYs), item.expected, item.name)
  const line = [{ y: 0.3, half: 0.01, text: 'Der Straßenbau ruht' }]
  const personal = new Set(['strassenbahn'])
  assert.equal(reading.mergeReadLines('0.3000\tDer Straßenbahn ruht', line, [0.3], personal), '0.30000\tDer Straßenbahn ruht', 'a correction from before the mark, known from the personal dictionary')
  assert.equal(reading.mergeReadLines('0.3000\tDer Straßenbauer ruht', line, [0.3], personal), '0.3000\tDer Straßenbau ruht', 'any other old line is read anew')
  for (const item of cases.search) {
    assert.equal(reading.searchableTranscript(item.stored, item.reading), item.expected, item.name)
    assert.equal(store.searchableTranscript(item.stored, item.reading), item.expected, `${item.name} (main process)`)
  }
  for (const item of cases.margin) assert.equal(margin.replaceTranscriptWord(item.transcript, item.from, item.to, item.line), item.expected, item.name)
  assert.equal(update.transcriptAfterConversion('0.10000\tMaus\n0.2000\talt', 'Neu', 'page'), '0.10000\tMaus\nNeu', 'a page conversion keeps the corrected line')
  const wholeReading = { text: 'Milch kaufen\nHoile steht dort', whole: true }
  assert.equal(update.transcriptAfterConversion('0.1000\tMilch kaufen\n0.2000\tHoile steht dort', 'Haus steht dort', 'page', wholeReading), 'Haus steht dort\nMilch kaufen', 'a line taken out of the text stays findable, a corrected one is replaced')
  assert.equal(update.transcriptAfterConversion('0.1000\tHoile', 'Haus', 'page', { text: 'Hoile', whole: true }), 'Haus', 'a corrected word does not stay beside its correction')
  assert.equal(update.transcriptAfterConversion('0.1000\tMilch\n0.2000\tKritzel Baum', 'Milch', 'page', { text: 'Milch', whole: false }), '0.2000\tKritzel Baum\nMilch', 'a stored line that the conversion left out stays')
  assert.equal(update.transcriptAfterConversion('0.1000\tMilch\nNeu', 'Neu', 'selection'), '0.1000\tMilch\nNeu', 'the same selection twice adds one line')

  const strokes = cases.key.strokes.map((points) => ({ points: points.map(([x, y]) => ({ x, y })) }))
  assert.equal(await inkReadingKey(strokes, 1), cases.key.expected)
  assert.equal(store.inkReadingKey(strokes, 1), cases.key.expected)
  assert.notEqual(store.inkReadingKey(strokes, 2), cases.key.expected, 'a newer reader does not find old readings')
  // The grid of the note file: the same ink has the same key before and after a save, drawings do not count.
  const saved = strokes.map((stroke) => ({ points: stroke.points.map(({ x, y }) => ({ x: Math.round(x * 65535) / 65535, y: Math.round(y * 65535) / 65535 })) }))
  assert.equal(store.inkReadingKey([...saved, { purpose: 'art', points: [{ x: 0, y: 0 }] }], 1), cases.key.expected)

  const readings = store.createInkReadings({ directory, maxEntries: 3 })
  assert.equal((await readings.read(strokes)).text, null)
  await readings.save(cases.key.expected, '0.2500\tHallo')
  assert.equal((await readings.read(strokes)).text, '0.2500\tHallo')
  assert.deepEqual(await readings.read([{ purpose: 'art', points: [{ x: 0, y: 0 }] }]), { missing: null, text: null })
  assert.equal((await readings.read(strokes)).missing, null)
  const moved = structuredClone(strokes)
  moved[0].points[0].x += 0.001
  assert.equal((await readings.read(moved)).text, null, 'changed ink has no reading')
  await assert.rejects(readings.save('../outside', 'x'))
  for (let index = 0; index < 3; index += 1) await readings.save(String(index).repeat(64), 'x'.repeat(10))
  assert.deepEqual([(await readings.stats()).entries, fs.readdirSync(directory).length], [3, 3], 'limited in size')
  assert.equal((await readings.read(strokes)).text, null, 'the oldest reading went first')
  assert.equal(await readings.full(), true, 'a full store takes no page nobody opened')
  fs.rmSync(directory, { recursive: true })
  assert.equal((await readings.read(strokes)).text, null)
  const again = store.createInkReadings({ directory })
  await again.save(cases.key.expected, '0.2500\tHallo')
  assert.equal((await store.createInkReadings({ directory }).read(strokes)).text, '0.2500\tHallo', 'works again after the folder was deleted')
  assert.equal(await again.full(), false)
  await again.save(cases.key.expected, '')
  assert.deepEqual([(await again.read(strokes)).missing, await again.has(cases.key.expected)], [null, true], 'a page without text counts as read')
  assert.equal(store.searchableTranscript('0.1000\tNotiz', ''), '0.1000\tNotiz', 'and hides nothing the note says')
  // The ink the background reader gets names the same key, so its reading is found for the note.
  const packed = store.packInk({ strokes: [...strokes, { purpose: 'art', points: [{ x: 0, y: 0 }] }], sourceWidth: 800 })
  assert.deepEqual([packed.width, packed.height, packed.counts.length], [800, 1273, strokes.length])
  let at = 0
  const unpacked = Array.from(packed.counts, (count) => ({ points: Array.from({ length: count }, () => ({ x: packed.grid[at++] / 65535, y: packed.grid[at++] / 65535 })) }))
  assert.equal(await inkReadingKey(unpacked, 1), cases.key.expected)
  assert.equal(store.packInk({ strokes: [] }), null)

  // Ink without a point is nothing to read. (It came up as unread again and again, and no other note got its turn.)
  assert.equal((await again.read([{ points: [] }])).missing, null, 'strokes without points are no handwriting')
  const questions = (pages) => ({
    readKeys: async () => new Set(pages.map(({ key }) => key)),
    readingSaved: async () => {},
    nextUnread: async (skip) => {
      for (const { key, ink } of pages) if (!await again.has(key) && !skip(key)) return { inkKey: key, read: async () => ({ ink }) }
      return null
    },
  })
  const page = (list) => ({ key: store.inkReadingKey(list), ink: { strokes: list } })
  const empty = page([{ points: [] }])
  const real = page(moved)
  const asked = []
  for (let round = 0; round < 4; round += 1) asked.push((await store.nextUnreadPage(questions([empty, real]), again, () => false))?.key ?? null)
  assert.deepEqual(asked, [null, real.key, real.key, real.key], 'an index that names it anyway gets past it')

  // Every pause while writing leaves a reading of the page as it was then: a full store drops those, not the reader.
  const folder = path.join(directory, 'versions')
  const small = store.createInkReadings({ directory: folder, maxEntries: 20 })
  await small.save(cases.key.expected, '0.2500\tHallo')
  for (let index = 0; index < 18; index += 1) await small.save(index.toString(16).padStart(64, '0'), 'alt')
  assert.equal(await small.full(), true)
  const used = { ...questions([real]), readKeys: async () => new Set([cases.key.expected]) }
  assert.equal((await store.nextUnreadPage(used, small, () => false))?.key, real.key, 'the background reading goes on')
  assert.deepEqual([(await small.stats()).entries, (await small.read(strokes)).text], [1, '0.2500\tHallo'], 'the reading in use stays')
  const inUse = store.createInkReadings({ directory: folder, maxEntries: 1 })
  assert.equal(await store.nextUnreadPage(used, inUse, () => false), null, 'full of readings in use: nothing is pushed out')
  // A failing formula model (an optional download) must not bring a closed card back. Not reachable with test data only.
  const board = fs.readFileSync(path.join(here, '..', 'src', 'components', 'DrawingBoard.tsx'), 'utf8')
  assert.match(board, /Optional formula model failed[^\n]*\n\s*\}\n\s*if \(runId !== recognitionRunRef\.current\) return\n/u)
  console.log('ok page reading')
} finally {
  await server.close()
  fs.rmSync(directory, { recursive: true, force: true })
}
