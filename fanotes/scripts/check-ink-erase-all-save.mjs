// A page the user emptied on purpose is saved, also when a section move is the newest undo step.
//
// Main `saveDrawing` refuses an empty page without an undo or redo step over stored strokes
// (ink-save-guard.cjs): that is what a board sends whose stored page never loaded. The board stores only the
// history after the newest section move or resize (`trimUnreplayableHistory`). Erase every stroke, then drag
// a section edge: the erase step is trimmed away, the page went out with no history, and the guard silently
// kept the old file. The erased handwriting was back at the next open and the section change was gone.
//
// The page now stores one empty undo step in that case, so the guard can tell it from a page that never loaded.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const guard = require('../electron/ink-save-guard.cjs')
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const { decodeInkHistory, encodePersistedInkHistory } = await server.ssrLoadModule('/src/lib/inkHistory.ts')
  assert.equal(typeof encodePersistedInkHistory, 'function', 'inkHistory.ts exports encodePersistedInkHistory')

  const stroke = (id, x) => ({ id, color: '#1f2937', baseWidth: 2.4, points: [{ x, y: 0.2, t: 0, pressure: 0.5, pointerType: 'pen' }] })
  const first = stroke('first', 0.1)
  const second = stroke('second', 0.4)
  // The stored page: two strokes, as the last save wrote them.
  const recordText = JSON.stringify({ schemaVersion: 1, title: 'Handschrift', strokes: [first, second] })
  const page = (strokes, inkHistory) => ({
    schemaVersion: 1,
    title: 'Handschrift',
    strokes,
    sections: [{ id: 's1', title: 'Teil 1', top: { x: 0, y: 0.1 } }],
    ...(inkHistory ? { inkHistory } : {}),
  })
  const refused = (document) => guard.refusesEmptyInkSave({ document, large: false, recordText, companionText: null })

  // The board's stacks after: erase everything, then drag a section edge (`shiftSectionAsStep`).
  const eraseStep = [first, second]
  const sectionStep = []
  const unreplayable = new WeakSet([sectionStep])
  const isUnreplayable = (entry) => unreplayable.has(entry)

  // 1. Erase only: the erase step explains the empty page (as before).
  const eraseOnly = encodePersistedInkHistory([], [eraseStep], [], isUnreplayable)
  assert.deepEqual(eraseOnly.undo, [[{ extra: 0 }, { extra: 1 }]])
  assert.equal(refused(page([], eraseOnly)), false, 'an erased page is saved')

  // 2. Erase, then move a section: the page is still saved.
  const afterMove = encodePersistedInkHistory([], [eraseStep, sectionStep], [], isUnreplayable)
  assert.ok(afterMove, 'an emptied page keeps a history step after a section move')
  assert.equal(refused(page([], afterMove)), false, 'erase everything + section move: the empty page is saved, not silently refused')
  assert.deepEqual(afterMove, { extras: [], undo: [[]], redo: [] }, 'the stored step restores nothing: no erased stroke rides along')
  // The marker is a valid history for every reader: it reloads as one step that changes nothing.
  assert.deepEqual(decodeInkHistory([], JSON.parse(JSON.stringify(afterMove)), () => null), { undo: [[]], redo: [] })

  // 3. The same through redo: undo the section move, redo it. The redo stack holds only the section step.
  const afterUndoAll = encodePersistedInkHistory([], [], [sectionStep], isUnreplayable)
  assert.equal(refused(page([], afterUndoAll)), false, 'an emptied page whose only redo step is a section move is saved')

  // 4. Unchanged: a page with strokes stores only the replayable part, and none when nothing is replayable.
  assert.equal(encodePersistedInkHistory([first], [[], sectionStep], [], isUnreplayable), null)
  assert.deepEqual(encodePersistedInkHistory([first], [sectionStep, []], [], isUnreplayable), { extras: [], undo: [[]], redo: [] })

  // 5. Unchanged: a board with no history at all (the stored page never loaded) sends none and stays refused.
  assert.equal(encodePersistedInkHistory([], [], [], isUnreplayable), null)
  assert.equal(refused(page([])), true, 'an empty page without any step is still refused over stored strokes')

  // The board builds its saved history through this function.
  assert.match(board, /const inkHistory = encodePersistedInkHistory\(strokesRef\.current, undoRef\.current\.filter\(changesInk\), redoRef\.current\.filter\(changesInk\), \(entry\) => resizeStepsRef\.current\.has\(entry\)\)/)

  console.log('ink-erase-all-save ok')
} finally {
  await server.close()
}
