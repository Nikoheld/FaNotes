// Undo and redo of whole text boxes (lib/boxHistory.ts): only what this window left, under the box's own id, in the order of the
// text's and the pen's steps, moved along with a growing sheet.
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { applyNoteTextFieldOps, diffNoteTextFields, mergeNoteTextFields } from '../electron/noteTextFieldMerge.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { createBoxHistory } = await server.ssrLoadModule('/src/lib/boxHistory.ts')
  const { noteTextFieldsAfterOriginGrow } = await server.ssrLoadModule('/src/lib/noteTextField.ts')
  const box = (id, patch = {}) => ({ id, page: 1, x: 0.2, y: 0.4, width: 0.3, fontSize: 16, text: id, aspect: 1.4, updatedAt: 100, ...patch })
  const depth = (text = 0, ink = 0) => ({ text: { undo: text, redo: 0 }, ink: { undo: ink, redo: 0 } })
  const ask = (fields, more = {}) => ({ fields, from: 'page', depths: depth(), ...more })
  const [a, b] = [box('a'), box('b', { y: 0.6 })]

  // Taken off, saved with the mark of its deletion, back: the same box, newer than that mark, so it stays on every device.
  let history = createBoxHistory()
  history.add(b, null, depth())
  const now = Date.now()
  const disk = applyNoteTextFieldOps([a, b], [], diffNoteTextFields([a, b], [a], now), now)
  assert.deepEqual(disk.fields.map(({ id }) => id), ['a'])
  const back = history.step('undo', ask([a]))
  assert.deepEqual(back.map(({ id, text, x, y }) => [id, text, x, y]), [['a', 'a', 0.2, 0.4], ['b', 'b', 0.2, 0.6]])
  const again = applyNoteTextFieldOps(disk.fields, disk.tombstones, diffNoteTextFields(disk.fields, back, now + 5), now + 5)
  assert.deepEqual(again.fields.map(({ id }) => id), ['a', 'b'])
  assert.equal(again.tombstones.length, 0)
  // Another device typed in the box all along: one box, with its text.
  assert.deepEqual(mergeNoteTextFields([a, b], back, [a, box('b', { y: 0.6, text: 'typed', updatedAt: now + 50 })]).map(({ text }) => text), ['a', 'typed'])
  assert.deepEqual(history.step('redo', ask(back)).map(({ id }) => id), ['a'])

  // The box is there again (the others typed in it): the step is dropped. Redo never takes off a box with a text not seen here.
  assert.equal(history.step('undo', ask([a, box('b', { text: 'typed' })])), null)
  history = createBoxHistory()
  history.add(b, null, depth())
  history.step('undo', ask([a]))
  assert.equal(history.step('redo', ask([a, box('b', { y: 0.6, text: 'typed' })])), null)

  // Moved: back and forward, never over a move of the others.
  const moved = box('a', { x: 0.5 })
  history = createBoxHistory()
  history.add(a, moved, depth())
  assert.equal(history.step('undo', ask([box('a', { x: 0.7 })])), null)
  history.add(a, moved, depth())
  assert.equal(history.step('undo', ask([moved]))[0].x, 0.2)
  assert.equal(history.step('redo', ask([a]))[0].x, 0.5)
  history.add(a, a, depth())
  assert.equal(history.step('undo', ask([moved]))[0].x, 0.2, 'a drag that ends where it began is no step')

  // Order: a newer step of the text (or the pen) goes first, and only that of the place the key was pressed in.
  history = createBoxHistory()
  history.add(a, moved, depth(2, 1))
  assert.equal(history.step('undo', ask([moved], { from: 'text', depths: depth(3, 1) })), null)
  assert.equal(history.step('undo', ask([moved], { from: 'ink', depths: depth(2, 2) })), null)
  assert.ok(history.step('undo', ask([moved], { from: 'text', depths: depth(2, 9) })))
  assert.equal(history.step('redo', ask([a], { from: 'text', depths: depth(1, 9) })), null, 'the text comes first on the way forward')
  assert.ok(history.step('redo', ask([a], { from: 'text', depths: depth(2, 9) })))
  history.step('undo', ask([moved]))
  history.endRedo()
  assert.equal(history.step('redo', ask([a])), null)

  // In the box: only its own last move, while nothing was typed since.
  history.add(a, moved, depth())
  assert.equal(history.step('undo', ask([moved, b], { only: 'b' })), null)
  assert.equal(history.step('undo', ask([{ ...moved, text: 'more' }], { only: 'a' })), null)
  assert.ok(history.step('undo', ask([moved], { only: 'a' })))

  // The sheet grew by 100 px at the left and 50 px at the top while the box was off: it lies on the same spot of the paper.
  const [from, to] = [{ width: 1000, height: 1400 }, { width: 1100, height: 1450, padX: 100, padY: 50 }]
  const grow = (fields) => noteTextFieldsAfterOriginGrow(fields, from, to)
  history = createBoxHistory()
  history.add(b, null, depth())
  history.grow(grow, false)
  const grown = history.step('undo', ask([]))[0]
  assert.ok(Math.abs(grown.x * 1100 - (0.2 * 1000 + 100)) < 0.01 && Math.abs(grown.y * 1450 - (0.6 * 1400 + 50)) < 0.01 && Math.abs(grown.width * 1100 - 300) < 0.01, JSON.stringify(grown))
  // Grown on screen only and shown as in the file again: the place in the file.
  history = createBoxHistory()
  history.add(b, null, depth())
  history.grow(grow, true)
  history.endHeld(false)
  assert.equal(history.step('undo', ask([]))[0].x, 0.2)

  // The file did not answer: the step waits where it was, and until it does the moves before it are out of reach, too.
  history = createBoxHistory()
  history.add(b, null, depth())
  assert.ok(history.step('undo', ask([a])))
  history.putBack('undo')
  assert.equal(history.step('redo', ask([a])), null)
  assert.equal(history.step('undo', ask([a]), true), null, 'not while the file cannot be read')
  assert.equal(history.step('undo', ask([a])).length, 2)
  console.log('box-history: ok')
} finally {
  await server.close()
}
