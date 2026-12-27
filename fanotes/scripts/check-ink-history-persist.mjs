import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { fittingInkHistory, inkHistoryFits, inkStrokeMark, withInkHistoryMark } from '../electron/inkHistoryMark.mjs'
import { expandPackedStroke, packInk } from '../electron/famdPack.mjs'

const famd = createRequire(import.meta.url)('../electron/famd.cjs')

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const { INK_HISTORY_LIMIT, INK_HISTORY_MIN_STEPS, INK_HISTORY_REF_BUDGET, decodeInkHistory, encodeInkHistory, trimUnreplayableHistory } = await server.ssrLoadModule('/src/lib/inkHistory.ts')
const { readSavedInkStrokes } = await server.ssrLoadModule('/src/lib/inkDocument.ts')
const { drawingDocumentJson, savedStrokeMark } = await server.ssrLoadModule('/src/lib/drawingJson.ts')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')

const stroke = (id, x) => ({ id, points: [{ x, y: 0.2 }] })

try {
  assert.equal(INK_HISTORY_LIMIT, 80)

  const kept = stroke('kept', 0.1)
  const also = stroke('also', 0.4)
  const erased = stroke('erased', 0.7)
  const live = [kept, also]
  const undo = [[], [kept], [kept, also, erased]]
  const redo = [[kept, also]]
  const encoded = encodeInkHistory(live, undo, redo)
  assert.ok(encoded)
  assert.deepEqual(encoded.extras.map((entry) => entry.id), ['erased'])
  assert.deepEqual(encoded.undo, [
    [],
    [{ live: 0 }],
    [{ live: 0 }, { live: 1 }, { extra: 0 }],
  ])
  assert.deepEqual(encoded.redo, [[{ live: 0 }, { live: 1 }]])

  const reloadedLive = JSON.parse(JSON.stringify(live))
  const reloaded = decodeInkHistory(
    reloadedLive,
    JSON.parse(JSON.stringify(encoded)),
    (entry) => (entry && typeof entry === 'object' && typeof entry.id === 'string' ? entry : null),
  )
  assert.equal(reloaded.undo.length, 3)
  assert.equal(reloaded.redo.length, 1)
  assert.equal(reloaded.undo[2][0], reloadedLive[0], 'undo must share the reloaded live stroke')
  assert.equal(reloaded.undo[2][1], reloadedLive[1])
  assert.notEqual(reloaded.undo[2][2], reloadedLive[0])
  assert.equal(reloaded.undo[2][2].id, 'erased')
  assert.equal(reloaded.redo[0][0], reloadedLive[0])
  reloadedLive[0].points[0].x = 0.55
  assert.equal(reloaded.undo[1][0].points[0].x, 0.55, 'a page grow must move the shared history stroke once')

  const document = JSON.stringify({ strokes: live, inkHistory: encoded })
  assert.equal(document.split('"erased"').length - 1, 1, 'an erased stroke is stored once')
  assert.equal(document.split('"kept"').length - 1, 1, 'a live stroke is not copied into every undo step')

  assert.equal(encodeInkHistory(live, [], []), null)
  assert.deepEqual(decodeInkHistory(reloadedLive, undefined, () => null), { undo: [], redo: [] })
  assert.deepEqual(
    decodeInkHistory(reloadedLive, { extras: [], undo: [[{ live: 9 }]], redo: [] }, () => null),
    { undo: [], redo: [] },
    'a broken history must not replace the page',
  )
  const longUndo = Array.from({ length: INK_HISTORY_LIMIT + 5 }, () => [kept])
  const capped = encodeInkHistory(live, longUndo, [])
  assert.equal(capped.undo.length, INK_HISTORY_LIMIT)

  // A big page: the saved history is bounded by steps x strokes, so an autosave of 8000 strokes does not write 80 full lists.
  const bigLive = Array.from({ length: 8000 }, (_, index) => ({ index }))
  const bigUndo = Array.from({ length: INK_HISTORY_LIMIT }, (_, step) => bigLive.slice(0, 8000 - INK_HISTORY_LIMIT + step))
  const bigRedo = [bigLive.slice(0, 7000)]
  const big = encodeInkHistory(bigLive, bigUndo, bigRedo)
  const bigRefs = big.undo.reduce((sum, entry) => sum + entry.length, 0) + big.redo.reduce((sum, entry) => sum + entry.length, 0)
  assert.ok(bigRefs <= INK_HISTORY_REF_BUDGET + 8000, `saved history of a big page holds ${bigRefs} references`)
  assert.ok(big.undo.length >= INK_HISTORY_MIN_STEPS && big.undo.length < INK_HISTORY_LIMIT, `big page keeps ${big.undo.length} undo steps`)
  assert.deepEqual(big.undo.at(-1)[0], { live: 0 }, 'the newest step is the one kept')
  assert.equal(big.undo.at(-1).length, bigUndo.at(-1).length, 'the newest step is kept whole')
  const small = encodeInkHistory(bigLive.slice(0, 200), Array.from({ length: INK_HISTORY_LIMIT }, () => bigLive.slice(0, 200)), [])
  assert.equal(small.undo.length, INK_HISTORY_LIMIT, 'a small page keeps all steps')

  // ── The steps count only for the strokes they were stored with (the tablet and older versions keep the field and change the strokes) ──
  {
    const drawn = (at, more = {}) => ({ color: '#111827', baseWidth: 3.2, pressureEnabled: true, brush: 'fineliner', points: Array.from({ length: 9 }, (_, k) => ({ x: at + k / 97, y: 0.3 + k / 731, t: k * 7.5, pressure: 0.4 + k / 100, pointerType: 'pen' })), ...more })
    const strokes = [drawn(0.1), drawn(0.2), drawn(0.3), drawn(1.7), { ...drawn(0.5), points: [{ x: -0, y: 0.5 }, { x: 0.5, y: 0.5, tiltX: -0 }] }]
    const page = { schemaVersion: 1, sourceWidth: 900, sourceHeight: 1273.5, strokes, inkHistory: encodeInkHistory(strokes, [strokes.slice(0, 4)], []) }
    const saved = JSON.parse(drawingDocumentJson(withInkHistoryMark(page, savedStrokeMark)))
    assert.match(saved.inkHistory.page, /^1:5:/u)
    assert.deepEqual(saved, JSON.parse(JSON.stringify(withInkHistoryMark(page))), 'the mark of a cached stroke is that of its text')
    assert.equal(inkHistoryFits(saved), true)
    const stored = (ink, version) => famd.parseFamd(famd.serializeFamd('# x\n', { ...famd.emptyFamdPayload('2026-12-01T00:00:00.000Z'), ink }, version)).payload.ink
    for (const version of ['v1', 'v2']) {
      const back = stored(saved, version)
      assert.equal(inkHistoryFits(back), true, `read back from ${version}: the same strokes`)
      assert.equal(inkHistoryFits(stored(back, 'v2')), true, 'and stored once more')
      const changed = (what, strokesOf, more = {}) => assert.equal(inkHistoryFits({ ...back, strokes: strokesOf(back.strokes), ...more }), false, `${version}: ${what}`)
      changed('one added', (list) => [...list, drawn(0.6)])
      changed('one erased', (list) => list.filter((_, index) => index !== 1))
      changed('one erased and one added', (list) => [...list.slice(1), drawn(0.6)])
      changed('another order', ([first, second, ...rest]) => [second, first, ...rest])
      changed('one moved', ([first, ...rest]) => [{ ...first, points: first.points.map((point) => ({ ...point, x: point.x + 0.01 })) }, ...rest])
      changed('one in another colour', ([first, ...rest]) => [{ ...first, color: '#ff0000' }, ...rest])
      changed('a grown page', (list) => list, { sourceHeight: 2000 })
      const { page: _mark, ...older } = back.inkHistory
      assert.equal(inkHistoryFits({ ...back, inkHistory: older }), false, 'stored by an older version, without a mark')
    }
    // A stroke the board cannot use is left out when the page is read: the places after it would name others.
    for (const lost of [null, 7, {}, { points: 'x' }, { points: [] }, { points: [null, 3] }]) {
      const holed = JSON.parse(JSON.stringify(withInkHistoryMark({ ...page, strokes: [strokes[0], lost, ...strokes.slice(1)] })))
      assert.equal(readSavedInkStrokes(holed.strokes, '#111827').length, strokes.length, 'the board leaves it out')
      assert.equal(fittingInkHistory(holed), null, `no steps on a page with ${JSON.stringify(lost)}`)
    }
    assert.equal(readSavedInkStrokes([...saved.strokes, { points: [{}] }], '#111827').length, strokes.length + 1, 'and nothing else')
    const { page: _page, ...unmarked } = saved.inkHistory
    assert.equal(fittingInkHistory({ ...saved, inkHistory: unmarked }), null, 'steps without a mark are not used')
    assert.deepEqual(fittingInkHistory({ ...saved, strokes: [], inkHistory: unmarked }), { extras: [], undo: [[]], redo: [] }, 'an emptied page still says that it was emptied on purpose')
    // Packed for a heavy page: the board expands stroke by stroke and marks what it expanded.
    const many = Array.from({ length: 1200 }, (_, index) => drawn(index / 1300))
    const heavy = stored(JSON.parse(JSON.stringify(withInkHistoryMark({ ...page, strokes: many, inkHistory: encodeInkHistory(many, [many.slice(0, 1199)], []) }))), 'v2')
    const packed = packInk(heavy)
    const marks = packed.slim.strokes.map((entry) => inkStrokeMark(expandPackedStroke(entry, packed.packedInk)))
    assert.equal(inkHistoryFits(packed.slim, (_stroke, index) => marks[index]), true, 'a packed page')
    // An older version takes the steps as ever: it does not look at the mark.
    assert.equal(decodeInkHistory(saved.strokes, saved.inkHistory, () => null).undo.length, 1)
  }
  assert.match(board, /withFittingInkHistory\(JSON\.parse\(initialDrawingJson\)\)[\s\S]{0,1200}decodeInkHistory\(strokes, raw\.inkHistory/)
  assert.match(board, /const encoded = fittingInkHistory\(raw, \(_stroke, index\) => marks\[index\]\)/)
  assert.match(board, /drawingDocumentJson\(withInkHistoryMark\(drawing, savedStrokeMark\)\)/)
  assert.match(board, /undoRef\.current = history\.undo/)
  assert.match(board, /redoRef\.current = history\.redo/)
  assert.match(board, /const changesInk = \(entry: InkStroke\[\]\) => conversionStepsRef\.current\.get\(entry\)\?\.cleared !== false/)
  // A dissolved section is a step without ink: stored, it would cost a Ctrl+Z that does nothing.
  assert.match(board, /const changesInk = .*&& !resizeStepsRef\.current\.get\(entry\)\?\.bands$/m)
  assert.match(board, /const inkHistory = encodePersistedInkHistory\(strokesRef\.current, undoRef\.current\.filter\(changesInk\), redoable\.filter\(changesInk\), \(entry\) => resizeStepsRef\.current\.has\(entry\)\)/)

  // A section move or resize is replayed from memory only: a reloaded history starts after the newest one.
  const mark = new Set()
  const step = (name, resize = false) => { const entry = [name]; if (resize) mark.add(entry); return entry }
  const [u0, u1, u2, u3] = [step('u0'), step('u1', true), step('u2'), step('u3')]
  const [r0, r1, r2] = [step('r0'), step('r1', true), step('r2')]
  const trimmed = trimUnreplayableHistory([u0, u1, u2, u3], [r0, r1, r2], (entry) => mark.has(entry))
  assert.deepEqual(trimmed.undo, [u2, u3], 'undo keeps only the steps newer than the last resize step')
  assert.deepEqual(trimmed.redo, [r2], 'redo keeps the steps that are redone before the resize step')
  const plain = trimUnreplayableHistory([u0, u2], [r0], (entry) => mark.has(entry))
  assert.deepEqual(plain, { undo: [u0, u2], redo: [r0] }, 'a history without such steps is kept whole')
  assert.match(board, /\.\.\.\(inkHistory \? \{ inkHistory \} : \{\}\)/)
  assert.doesNotMatch(board, /SCRIBBLE_ERASE_NOTICE_TEXT/)
  assert.doesNotMatch(board, /Konvertierung eingefügt\./)
  assert.doesNotMatch(board, /Einige Zeichen sind noch unsicher/)

  console.log(JSON.stringify({
    steps: reloaded.undo.length,
    shared: true,
    extras: encoded.extras.length,
    survivesReload: true,
  }))
  console.log('ink-history-persist ok')
} finally {
  await server.close()
}
