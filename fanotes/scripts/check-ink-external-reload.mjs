// An open page whose file changed (the other device's strokes): the plan takes only strokes appended at the end,
// whatever the file layout (plain points or a packed column list); every other change is a reload.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { planExternalInk, strokeFingerprint } = await server.ssrLoadModule('/src/lib/inkExternalReload.ts')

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

// After this board's own save the file holds the page with a whole-pixel box and the strokes rescaled by it: tolerant compare.
const rounded = base.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p, x: p.x * 1.0000056, y: p.y * 1.0000056 })) }))
const savedPage = (list) => ({ page: page(list, { sourceWidth: 899.99 }) })
assert.equal(planExternalInk(savedPage(base), plain([...rounded, stroke('n1', 0.5)]), undefined, true).kind, 'append', 'rounding after a save is the same page')
assert.equal(planExternalInk(savedPage(base), plain([...rounded, stroke('n1', 0.5)])).kind, 'replace', 'exact compare refuses it (the base is a file read)')
const shifted = base.map((s, i) => i === 7 ? { ...s, points: s.points.map((p) => ({ ...p, x: p.x + 0.002 })) } : s)
assert.equal(planExternalInk(savedPage(base), plain([...shifted, stroke("n1", 0.5)]), undefined, true).kind, 'replace', 'a moved stroke is still a reload')
assert.equal(planExternalInk(savedPage(base), plain([...base.map((s, i) => i === 3 ? { ...s, color: '#ff0000' } : s), stroke('n1', 0.5)]), undefined, true).kind, 'replace', 'a recolored stroke is still a reload')
assert.equal(planExternalInk(savedPage(base), { page: page([...rounded, stroke('n1', 0.5)], { sourceHeight: 1500 }) }, undefined, true).kind, 'replace', 'a taller page is still a reload')

// The board takes it (source guard): the plan decides, a refusal loads the page as before.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
assert.ok(board.includes('planExternalInk('), 'DrawingBoard uses the plan')
assert.ok(board.includes('onExternalInkRefused'), 'DrawingBoard hands a refusal back')
await server.close()
console.log('ink external reload: ok')
