import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const cjs = require(join(dirname(fileURLToPath(import.meta.url)), '../electron/search-ink.cjs'))

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const margin = await server.ssrLoadModule('/src/lib/marginTranscript.ts')
  const anchor = await server.ssrLoadModule('/src/lib/searchInkAnchor.ts')
  const update = await server.ssrLoadModule('/src/lib/transcriptUpdate.ts')

  // HR3: only the clicked line changes, and its stored position stays.
  const twice = '0.1000\tHallo Welt\n0.5000\tHallo Welt'
  assert.equal(
    margin.replaceTranscriptWord(twice, 'Welt', 'Erde', 1),
    '0.1000\tHallo Welt\n0.50000\tHallo Erde',
  )
  assert.equal(margin.replaceTranscriptWord(twice, 'Hallo', 'Hi', 0), '0.10000\tHi Welt\n0.5000\tHallo Welt')
  assert.equal(margin.replaceTranscriptWord('a b a', 'a', 'x', 0, 1), '0.15000\ta b x', 'the fifth decimal marks a corrected line')
  assert.equal(margin.replaceTranscriptWord('\n\nfoo bar\nbar', 'bar', 'z', 0), '\n\n0.00000\tfoo z\nbar')
  assert.equal(margin.replaceTranscriptWord('foo\nfoo', 'foo', 'x'), 'x\nfoo', 'no line index keeps first match')
  // HR4: dollar patterns stay literal.
  for (const to of ['$&', '$1', '$$', "$'", '$`', '5$']) {
    assert.equal(margin.replaceTranscriptWord('0.2000\ta b c', 'b', to, 0), `0.20000\ta ${to} c`)
    assert.equal(margin.replaceTranscriptWord('a b c', 'b', to), `a ${to} c`)
  }

  // HR5: lines without a position sit between positioned neighbours.
  const mixed = 'Alt\n0.2000\tEins\nZwischen\n0.8000\tDrei\nEnde'
  const at = (needle) => anchor.inkAnchorForQuery(mixed, needle).y
  assert.equal(at('eins'), 0.2)
  assert.ok(Math.abs(at('zwischen') - 0.5) < 1e-9)
  assert.equal(at('ende'), 0.8)
  assert.equal(at('alt'), 0.2)
  assert.equal(anchor.inkAnchorForQuery('aa\nbb\ncc', 'bb').y, 0.5)
  for (const needle of ['eins', 'zwischen', 'ende', 'alt']) {
    assert.equal(cjs.inkAnchorForQuery(mixed, needle).y, at(needle), `cjs matches ts for ${needle}`)
  }

  // Run planning.
  const plan = (strokeCount, previousStrokeCount, needsFullRebuild, hasUnpositionedLines = false) => (
    update.planTranscriptRun({ strokeCount, previousStrokeCount, needsFullRebuild, hasUnpositionedLines })
  )
  assert.deepEqual(plan(100, 90, false), { mode: 'band', recentStart: 66, prune: false })
  assert.deepEqual(plan(100, 90, true), { mode: 'all', recentStart: 0, prune: false })
  assert.deepEqual(plan(100, 90, false, true), { mode: 'all', recentStart: 0, prune: false })
  assert.deepEqual(plan(500, 480, false), { mode: 'band', recentStart: 456, prune: false })
  assert.deepEqual(plan(500, 520, true), { mode: 'band', recentStart: 260, prune: true })

  // HR1: an append run replaces the line it re-read.
  const lineY = (y) => y
  const ys = Array.from({ length: 30 }, (_, index) => (index < 20 ? 0.3 : 0.7))
  const band = update.bandStrokeIndexes(ys, 20)
  assert.equal(band.indexes.length, 10, 'only the strokes of the new row are read')
  const before = update.mergeTranscriptRun({
    existing: '',
    fresh: [{ y: lineY(0.3), text: 'Hallo Welt' }, { y: 0.7, text: 'Zweite Zeile' }],
    mode: 'all',
  })
  assert.equal(before, '0.3000\tHallo Welt\n0.7000\tZweite Zeile')
  const after = update.mergeTranscriptRun({
    existing: before,
    fresh: [{ y: 0.7, text: 'Zweite Zeile mehr' }],
    mode: 'band',
    band,
  })
  assert.equal(after, '0.3000\tHallo Welt\n0.7000\tZweite Zeile mehr', 'no duplicate variant of the re-read line')
  // Same reading twice stays one line.
  const again = update.mergeTranscriptRun({ existing: after, fresh: [{ y: 0.7, text: 'Zweite Zeile mehr' }], mode: 'band', band })
  assert.equal(again, after)
  // New row in between keeps order by position.
  const between = update.mergeTranscriptRun({
    existing: after,
    fresh: [{ y: 0.5, text: 'Mitte' }],
    mode: 'band',
    band: { lo: 0.5, hi: 0.5 },
  })
  assert.equal(between.split('\n').map((line) => line.split('\t')[1]).join('|'), 'Hallo Welt|Mitte|Zweite Zeile mehr')
  // Whole-page run drops everything old.
  assert.equal(update.mergeTranscriptRun({ existing: after, fresh: [], mode: 'all' }), '')
  // Legacy lines without a position stay in a band run, ahead of positioned ones.
  const legacy = update.mergeTranscriptRun({
    existing: 'Legacy\n0.3000\tAlt',
    fresh: [{ y: 0.3, text: 'Neu' }],
    mode: 'band',
    band: { lo: 0.3, hi: 0.3 },
  })
  assert.equal(legacy, 'Legacy\n0.3000\tNeu')
  assert.equal(update.hasUnpositionedTranscriptLines('Legacy\n0.3000\tAlt'), true)
  assert.equal(update.hasUnpositionedTranscriptLines('0.3000\tAlt\n\n'), false)

  // HR2: erasing on a page above the limit drops lines no stroke supports.
  const big = '0.1000\tGeloescht\n0.5000\tBleibt\n0.9000\tNeu alt'
  const pruned = update.mergeTranscriptRun({
    existing: big,
    fresh: [{ y: 0.9, text: 'Neu' }],
    mode: 'band',
    band: { lo: 0.88, hi: 0.92 },
    pruneToStrokeYs: [0.49, 0.5, 0.52, 0.9],
  })
  assert.equal(pruned, '0.5000\tBleibt\n0.9000\tNeu')

  // A band never reads more than a large window.
  const dense = Array.from({ length: 900 }, (_, index) => 0.4 + (index % 3) * 0.001)
  const capped = update.bandStrokeIndexes(dense, 880)
  assert.equal(capped.indexes.length, update.TRANSCRIPT_LARGE_WINDOW)
  assert.deepEqual(update.bandStrokeIndexes([], 0).indexes, [])

  // HR6: a huge stroke does not overflow the call stack.
  const { selectMathInkAtPoint } = await server.ssrLoadModule('/src/lib/mathInkSelection.ts')
  const points = Array.from({ length: 400_000 }, (_, index) => ({ x: (index % 1000) / 1000, y: 0.5, t: index, p: 0.5 }))
  const huge = { id: 'huge', color: '#000', baseWidth: 2, points }
  const picked = selectMathInkAtPoint([huge], { x: 0.5, y: 0.5 }, { width: 1000, height: 1000 })
  assert.ok(picked && picked.indexes.length === 1, 'huge stroke can be selected')
  console.log('transcript update checks passed')
} finally {
  await server.close()
}
