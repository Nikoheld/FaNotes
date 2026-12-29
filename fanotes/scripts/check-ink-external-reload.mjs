// An open page whose file changed (the other device's strokes): the plan takes only strokes appended at the end,
// whatever the file layout (plain points or a packed column list); every other change is a reload.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { planExternalInk, strokeFingerprint, arrivedStrokeScale, boardEditedSince, externalInkRetryDelay } = await server.ssrLoadModule('/src/lib/inkExternalReload.ts')

const stroke = (id, seed, count = 40) => ({ id, color: '#112233', baseWidth: 3, points: Array.from({ length: count }, (_, k) => ({ x: (seed + k * 0.002) % 1, y: 0.1 + k * 0.001, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) })
const page = (strokes, extra = {}) => ({ schemaVersion: 1, title: 'T', sourceWidth: 900, sourceHeight: 1273, updatedAt: 'a', strokes, ...extra })
/** The packed layout: stroke entries name their samples in one column list. */
const pack = (strokes) => {
  const columns = []
  const entries = strokes.map((s) => {
    const at = columns.length / 6
    for (const p of s.points) columns.push(p.x, p.y, p.pressure, p.t, p.tiltX, p.tiltY)
    const { points, ...rest } = s
    return { ...rest, famdOpen: { at, n: points.length, ptr: 'pen' } }
  })
  return { page: page(entries), columns: Float64Array.from(columns) }
}
const base = Array.from({ length: 30 }, (_, i) => stroke(`s${i}`, i / 40))
const plain = (list, extra) => ({ page: page(list, extra) })

assert.equal(planExternalInk(plain(base), plain(base)).kind, 'same')
const plus = [...base, stroke('n1', 0.5), stroke('n2', 0.6)]
let plan = planExternalInk(plain(base), plain(plus))
assert.deepEqual(plan, { kind: 'append', add: [30, 31], points: 80 })
// The same change between a plain page and a packed one (the file is repacked once it is heavy).
plan = planExternalInk(plain(base), pack(plus))
assert.deepEqual(plan.add, [30, 31], 'plain before, packed after')
plan = planExternalInk(pack(base), pack(plus))
assert.deepEqual(plan.add, [30, 31], 'packed both')
assert.equal(strokeFingerprint(base[3], null), strokeFingerprint(pack(base).page.strokes[3], pack(base).columns), 'one stroke, one fingerprint in both layouts')
// Strokes drawn here have no id: they are told apart by their place.
const bare = (list) => list.map(({ id, ...rest }) => rest)
assert.deepEqual(planExternalInk(plain(bare(base)), plain(bare(plus))).add, [30, 31], 'strokes without ids')
assert.equal(planExternalInk(plain(bare(base)), plain(bare([...base.slice(0, 5), stroke('x', 0.9), ...base.slice(6)]))).kind, 'replace', 'a stroke swapped, no ids')

const replaced = (next, reason) => assert.equal(planExternalInk(plain(base), next).kind, 'replace', reason)
replaced(plain(base.slice(0, 29)), 'a stroke removed')
replaced(plain([base[1], base[0], ...base.slice(2)]), 'reordered')
replaced(plain([...base.slice(0, 5), stroke('moved', 0.9), ...base.slice(6)]), 'another id')
const moved = base.map((s, i) => (i === 7 ? { ...s, points: s.points.map((p) => ({ ...p, x: p.x + 0.01 })) } : s))
replaced(plain(moved), 'a stroke moved')
replaced(plain(base.map((s, i) => (i === 7 ? { ...s, color: '#ff0000' } : s))), 'a stroke recoloured')
replaced(plain(base.map((s, i) => (i === 7 ? { ...s, points: s.points.map((p, k) => (k === 20 ? { ...p, pressure: 0.9 } : p)) } : s))), 'one sample changed in the middle')
replaced(plain([...base, stroke('s3', 0.3)]), 'an id twice')
replaced(plain(plus, { sourceHeight: 2000 }), 'the page grew')
replaced(plain(plus, { sections: [{ id: 'x' }] }), 'a section')
assert.equal(planExternalInk(plain(base), plain(plus, { updatedAt: 'b', searchTranscript: 'abc', inkHistory: { undo: [] } })).kind, 'append', 'times, transcript and history do not matter')
assert.equal(planExternalInk(plain(base), plain([...base, stroke('big', 0.1, 40_000)])).kind, 'replace', 'a very big addition is left to the full load')
assert.equal(planExternalInk(plain(base), plain([...base, { color: '#000', points: [] }])).kind, 'append', 'a new stroke needs no id')

// After this board's own save the file holds the page with a whole-pixel box and the strokes rescaled by the ratio of the boxes.
const ratio = 1 + 3e-6
const rescaled = (list, fn = (p) => p) => list.map((s) => ({ ...s, points: s.points.map((p) => fn({ ...p, x: p.x * ratio })) }))
const savedPage = (list) => ({ page: page(list, { sourceWidth: 899.99 }) })
const tol = (prev, next) => planExternalInk(prev, next, undefined, true)
assert.equal(tol(savedPage(base), plain([...rescaled(base), stroke('n1', 0.5)])).kind, 'append', 'a few millionths of the page after a save is the same page')
assert.equal(planExternalInk(savedPage(base), plain([...rescaled(base), stroke('n1', 0.5)])).kind, 'replace', 'exact compare refuses it (the base is a file read)')
// One pixel (1/900 of the page) is not rounding: a nudge by the other device is a reload, however small.
const nudged = (index, dx, dy = 0) => rescaled(base, (p) => p).map((s, i) => i === index ? { ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) } : s)
assert.equal(tol(savedPage(base), plain([...nudged(7, 1 / 900), stroke('n1', 0.5)])).kind, 'replace', 'a 1 px nudge in x')
assert.equal(tol(savedPage(base), plain([...nudged(7, 0, 1 / 1273), stroke('n1', 0.5)])).kind, 'replace', 'a 1 px nudge in y')
assert.equal(tol(savedPage(base), plain([...nudged(7, 0.6 / 900), stroke('n1', 0.5)])).kind, 'replace', 'more than half a pixel is a nudge')
assert.equal(tol(savedPage(base), plain([...nudged(7, 0.1 / 900), stroke('n1', 0.5)])).kind, 'append', 'a tenth of a pixel is what saving moves')
assert.equal(tol(savedPage(base), plain([...rescaled(base).map((s, i) => i === 3 ? { ...s, color: '#ff0000' } : s), stroke('n1', 0.5)])).kind, 'replace', 'a recolored stroke is still a reload')
assert.equal(tol(savedPage(base), plain([...rescaled(base).map((s, i) => i === 3 ? { ...s, baseWidth: 4 } : s), stroke('n1', 0.5)])).kind, 'replace', 'a wider stroke is still a reload')
assert.equal(tol(savedPage(base), plain([...rescaled(base, (p) => ({ ...p, pressure: p.pressure + 0.01 })), stroke('n1', 0.5)])).kind, 'replace', 'pressure is compared too')
assert.equal(tol(savedPage(base), { page: page([...rescaled(base), stroke('n1', 0.5)], { sourceHeight: 1500 }) }).kind, 'replace', 'a taller page is still a reload')
assert.equal(tol(savedPage(base), { page: page([...rescaled(base), stroke('n1', 0.5)], { sourceWidth: 900 }) }).kind, 'append', 'a box a hundredth of a pixel apart is the same box')
assert.equal(tol(savedPage(base), { page: page([...rescaled(base), stroke('n1', 0.5)], { sourceWidth: 901 }) }).kind, 'replace', 'a box a pixel apart is another box')

// The scale of strokes that wait: the page was judged when the model was at 1, the sheet was measured (x1.2) and saved while it
// waited; the save made the new base. The arrived strokes still come in the old frame and are scaled by what happened since.
{
  const id = { x: 1, y: 1, bx: 0, by: 0 }
  const rescaled = { x: 1.2, y: 1.1, bx: 0, by: 0 } // the model, scaled meanwhile
  assert.deepEqual(arrivedStrokeScale(rescaled, id), rescaled, 'taken in the frame the page was judged in')
  assert.notDeepEqual(id, arrivedStrokeScale(rescaled, id), 'the reset would have lost the 1.2')
  assert.deepEqual(arrivedStrokeScale(rescaled, rescaled), id, 'a page made after the rescale needs none')
  // The page grew from 1000 to 1500 px while a page planned on 1000 waited: y = 0.5 is 500 px, which is 1/3 of the new page.
  const grown = { x: 1, y: 1000 / 1500, bx: 0, by: 0 }
  const to = arrivedStrokeScale(grown, id)
  assert.ok(Math.abs(0.5 * to.y + to.by - 1 / 3) < 1e-12, 'a bottom growth moves the arrived strokes with the rest')
  // A pad of 200 px on top of the growth (written above the top edge): 500 px becomes 700 px of 1700.
  const padded = { x: 1, y: (1000 / 1700) , bx: 0, by: 200 / 1700 }
  const both = arrivedStrokeScale(padded, id)
  assert.ok(Math.abs(0.5 * both.y + both.by - 700 / 1700) < 1e-12, 'a pad moves them too')
  // And relative to a base made after the growth (a save after it): nothing to do.
  const same = arrivedStrokeScale(padded, padded)
  assert.ok(Math.abs(same.y - 1) < 1e-12 && Math.abs(same.by) < 1e-12, 'a page made after the growth needs none')
}
// A page that arrives never gives up waiting: the delay only slows down.
for (const attempt of [0, 39, 40, 329, 330, 100000]) assert.ok(Number.isFinite(externalInkRetryDelay(attempt)) && externalInkRetryDelay(attempt) > 0, `retry ${attempt} has a delay`)
assert.ok(externalInkRetryDelay(100000) >= externalInkRetryDelay(0), 'and it does not get shorter')
// Edited while the page waited: by content, not by number (an erase and a new stroke keep the count).
{
  const a = {}; const b = {}; const c = {}; const fresh = {}
  assert.equal(boardEditedSince([a, b, c], [a, b, c]), false)
  assert.equal(boardEditedSince([a, b, c], [a, b, fresh]), true, 'one erased, one drawn: the same number, not the same strokes')
  assert.equal(boardEditedSince([a, b, c], [a, b]), true)
  assert.equal(boardEditedSince([a, b, c], [a, b, c, fresh]), true)
}

// The board takes it (source guard): the plan decides, a refusal loads the page as before.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
assert.ok(board.includes('planExternalInk('), 'DrawingBoard uses the plan')
assert.ok(board.includes('onExternalInkRefused'), 'DrawingBoard hands a refusal back')
assert.ok(board.includes('arrivedStrokeScale(') && board.includes('boardEditedSince('), 'DrawingBoard scales by the change since the plan and decides unsaved by content')
assert.ok(board.includes("refuse('pdf')") && board.includes("refuse('live')"), 'a PDF sheet and a live note load the page as a whole')
assert.ok(!board.includes('gave up') && board.includes('pendingSolverTapRef.current || dirtyRef.current'), 'a page that arrived is never dropped, and a dot that waits its double-tap window holds it back')
assert.ok(!board.includes('frameTrustedRef') && !board.includes('scaleEpochRef'), 'no scale reset at the save echo')
// No board is made again under the pen (App.tsx): what counts as a hand on the sheet, and that every way goes through one gate.
{
  const { handOnSheet, watchSheetHands, TEXT_BOX_REST_MS } = await server.ssrLoadModule('/src/lib/sheetHands.ts')
  const host = new EventTarget()
  const send = (name, where, fields = {}) => {
    const event = Object.assign(new Event(name), fields)
    Object.defineProperty(event, 'target', { value: { closest: (selector) => (selector.includes(where) ? {} : null) } })
    host.dispatchEvent(event)
  }
  const stop = watchSheetHands(host)
  assert.equal(handOnSheet(), false)
  send('pointerdown', '.toolbar', { pointerId: 1 })
  assert.equal(handOnSheet(), false, 'a click beside the sheet')
  send('pointerdown', '.unified-paper', { pointerId: 2 })
  send('pointerdown', '.lw-drawing-board', { pointerId: 3 })
  send('pointerup', '.toolbar', { pointerId: 2 })
  assert.equal(handOnSheet(), true, 'the second one is still down')
  send('pointermove', '.unified-paper', { pointerId: 3, buttons: 1 })
  assert.equal(handOnSheet(), true)
  send('pointermove', '.unified-paper', { pointerId: 3, buttons: 0 })
  assert.equal(handOnSheet(), false, 'a lift the window did not hear of')
  send('pointerdown', '.unified-paper', { pointerId: 4 })
  send('pointercancel', '.unified-paper', { pointerId: 4 })
  assert.equal(handOnSheet(), false)
  send('keydown', '.markdown-editor')
  assert.equal(handOnSheet(), false, 'keys in the note text')
  send('beforeinput', 'data-note-text-field-editor')
  assert.equal(handOnSheet(), true, 'keys in a text box')
  assert.equal(handOnSheet(performance.now() + TEXT_BOX_REST_MS + 1), false, 'a box that only has the caret holds nothing back')
  stop()
  assert.equal(handOnSheet(), false)
  const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
  const part = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)))
  const remake = part('const remakeBoard = useCallback(', '}, [boardInUse])')
  assert.match(remake, /boardInUse\(\)\) \{[\s\S]*bringInkRef[\s\S]*return[\s\S]*flushSync\(/u, 'the look at the board and the new board are one step')
  const arrivals = part('const reloadOpenBoardInk = useCallback(', '// Test-only, like `__injectRemoteChange`') + part('const reloadNoteInk = useCallback(', '}, [inkArrivals, latestNoteContent, pageStillRead, remakeBoard])')
  assert.ok(!arrivals.includes('drawingSessionFromLoad('), 'a page that arrives, or that the board refused, only makes the board again through remakeBoard')
  assert.ok(part('const bringInk = useCallback(', 'bringInkRef.current = ').match(/boardInUse\(\)/gu).length === 2, 'looked at before the file is read and after')
}
// A page of this app that comes back rounded, measured differently, or from before the sheet grew: nothing of it is new.
{
  const { strokesNotOnBoard } = await server.ssrLoadModule('/src/lib/inkExternalReload.ts')
  const box = (w, h) => ({ w, h, ox: 0, oy: 0 })
  const moved = (list, x, y) => list.map((item) => ({ ...item, points: item.points.map((point) => ({ ...point, x: Math.round(point.x * x * 65535) / 65535, y: Math.round(point.y * y * 65535) / 65535 })) }))
  const own = Array.from({ length: 20_000 }, (_, index) => ({ points: Array.from({ length: 12 }, (_point, k) => ({ x: 0.05 + (index % 60) * 0.015 + k * 0.001, y: 0.002 + Math.floor(index / 60) * 0.0029 + (k % 4) * 0.0004 })) }))
  const other = { points: own[0].points.map((point) => ({ ...point, x: point.x + 0.004 })) }
  const before = Date.now()
  assert.equal(strokesNotOnBoard(moved(own, 1, 1), box(900, 12730), own, box(900, 12730)).length, 0, 'rounded by the file')
  assert.equal(strokesNotOnBoard(own, box(900, 12730), moved(own, 1, 12730 / 13000), box(900, 13000)).length, 0, 'from before the sheet grew')
  assert.equal(strokesNotOnBoard(own, box(900, 12730), own, box(1154, 16323)).length, 0, 'the same page measured differently')
  assert.deepEqual(strokesNotOnBoard([...own.slice(0, 5), other], box(900, 12730), own, box(900, 12730)), [other], 'a new stroke 3.6 px beside another one is new')
  const [tall, taller] = [box(1154, 145_200), box(1154, 145_900)]
  assert.equal(strokesNotOnBoard(moved(own, 1, 1), tall, own.map((item) => ({ points: item.points.map((point) => ({ x: point.x, y: point.y * tall.h / taller.h })) })), taller).length, 0, 'one step of the file is 2.2 px on a very tall page')
  const drawn = (y, t) => ({ points: [0, 1, 2, 3].map((k) => ({ x: 0.4 + k * 0.001, y: y / tall.h, t: t + k * 8 })) })
  assert.equal(strokesNotOnBoard([drawn(60_004, 9000)], tall, [drawn(60_000, 5000)], tall).length, 1, 'written at another time: another stroke, however near')
  assert.equal(strokesNotOnBoard([drawn(60_004, 5000)], tall, [drawn(60_000, 5000)], tall).length, 0, 'the same moment: the same stroke')
  assert.ok(Date.now() - before < 8000, `took ${Date.now() - before} ms`)
}
await server.close()
console.log('ink external reload: ok')
