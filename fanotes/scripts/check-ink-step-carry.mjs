// The undo and redo steps of the ink board carry entries in WeakMaps keyed by the step's array (a section resize, the layers
// of a layer change, a foreign erase). The strokes another device added are put into every step; the arrays made for that
// must take their entries along, or an undo after an arrival skips the resize, the layers or the foreign erase.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { carryStepEntries } = await server.ssrLoadModule('/src/lib/inkStepCarry.ts')

const resize = new WeakMap()
const layers = new WeakMap()
const foreign = new WeakMap()
const maps = [resize, layers, foreign]
const step = [{ id: 'a' }, { id: 'b' }]
resize.set(step, { deltaPx: 40 })
layers.set(step, { layers: ['l1'], active: 'l1' })
const plainStep = [{ id: 'c' }]
const added = [{ id: 'new' }]

// What the board did before: a new array, the entries stay behind with the old one (fail).
const before = [...step, ...added]
assert.equal(resize.get(before), undefined, 'a plain copy has no resize step: an undo would skip the section shift')
assert.equal(layers.get(before), undefined, 'a plain copy has no layers: an undo would not bring them back')

const carried = carryStepEntries(step, [...step, ...added], maps)
assert.deepEqual(carried.map((stroke) => stroke.id), ['a', 'b', 'new'])
assert.deepEqual(resize.get(carried), { deltaPx: 40 })
assert.deepEqual(layers.get(carried), { layers: ['l1'], active: 'l1' })
assert.equal(foreign.has(carried), false, 'only what the step had is carried')
foreign.set(plainStep, 3)
assert.equal(foreign.get(carryStepEntries(plainStep, [...plainStep, ...added], maps)), 3, 'a foreign erase step is carried')
assert.equal(resize.has(carryStepEntries(plainStep, [...plainStep], maps)), false, 'a step without a resize gets none')

// The board: every place that puts arrived strokes into the steps carries the entries.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
assert.ok(!/\.map\(\((?:step|snapshot)\) => \[\.\.\./u.test(board), 'no step is rebuilt as a plain array')
assert.equal((board.match(/carryStepEntries\(/gu) ?? []).length, 7, 'the page that arrives (two ways) and the live ink (undo and redo each) and the removal of converted ink carry the entries')
await server.close()
console.log('ink step carry: ok')
