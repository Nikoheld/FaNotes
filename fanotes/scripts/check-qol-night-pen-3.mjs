// Pen shortcut helpers and lasso selection bookkeeping (QoL night, pen round 3).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { cycleInkColor, stepPenWidth } = await server.ssrLoadModule('/src/lib/penShortcuts.ts')
  const { applyLasso, lassoSelectionAfter } = await server.ssrLoadModule('/src/lib/inkLasso.ts')

  const palette = ['#111111', '#222222', '#333333']
  assert.equal(cycleInkColor(palette, '#111111', 1), '#222222')
  assert.equal(cycleInkColor(palette, '#333333', 1), '#111111', 'wraps forward')
  assert.equal(cycleInkColor(palette, '#111111', -1), '#333333', 'wraps backward')
  assert.equal(cycleInkColor(palette, '#ABCDEF', 1), '#111111', 'unknown colour starts at the first')
  assert.equal(cycleInkColor(palette, '#ABCDEF', -1), '#333333')
  assert.equal(cycleInkColor(palette, '#222222'.toUpperCase(), 1), '#333333', 'case-insensitive')

  assert.equal(stepPenWidth(4, 1), 4.5)
  assert.equal(stepPenWidth(4, -1), 3.5)
  assert.equal(stepPenWidth(18, 1), 18)
  assert.equal(stepPenWidth(1, -1), 1)
  assert.equal(stepPenWidth(4.2, 1), 4.5, 'snaps to the slider step')

  assert.deepEqual(lassoSelectionAfter('delete', 5, [1, 2]), [])
  assert.deepEqual(lassoSelectionAfter('copy', 5, [1, 2]), [5, 6])
  assert.deepEqual(lassoSelectionAfter('move', 5, [1, 2]), [1, 2])
  assert.deepEqual(lassoSelectionAfter('recolor', 5, [3]), [3])
  const strokes = [0, 1, 2].map((i) => ({ points: [{ x: i, y: i }], color: '#000' }))
  const copied = applyLasso(strokes, [1], 'copy')
  assert.equal(copied.length, 4)
  assert.deepEqual(lassoSelectionAfter('copy', strokes.length, [1]), [3])
  assert.equal(copied[3].points[0].x, 1.03)

  // Wiring: the board keeps the shortcuts and the German tooltips that advertise them.
  const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
  for (const needle of ['eraserReturnRef', "toolKey === 'l'", 'cycleInkColor(colorChoices', 'stepPenWidth(penWidth', 'lassoSelectionAfter(action', 'Lasso (L)']) {
    assert.ok(board.includes(needle), `DrawingBoard lost ${needle}`)
  }
  // Follow-up fixes (pen 3b): undo/redo end the nudge burst and drop the lasso selection, commitLasso ignores
  // vanished indexes, the lasso closes with every other tool, the eraser remembers its way back in activateEraser.
  const undoBody = board.slice(board.indexOf('const undo = useCallback'), board.indexOf('undoNowRef.current = undo'))
  const redoBody = board.slice(board.indexOf('const redo = useCallback'), board.indexOf('const redo = useCallback') + 2600)
  for (const [name, body] of [['undo', undoBody], ['redo', redoBody]]) {
    assert.ok(body.includes('nudgeBurstRef.current = false'), `${name} must end the nudge burst`)
    assert.ok(body.includes('setLassoIndexes([])'), `${name} must clear the lasso selection`)
  }
  const commit = board.slice(board.indexOf('const commitLasso'), board.indexOf('const commitLasso') + 900)
  assert.ok(commit.includes('liveIndexes') && commit.includes('index < strokesRef.current.length'), 'commitLasso filters vanished indexes')
  for (const fn of ['activateDrawing', 'activateEraser', 'activateLaser']) {
    const start = board.indexOf(`const ${fn} = () => {`)
    assert.ok(board.slice(start, start + 500).includes('closeLasso()'), `${fn} closes the lasso`)
  }
  const eraser = board.slice(board.indexOf('const activateEraser = () => {'), board.indexOf('const activateEraser = () => {') + 500)
  assert.ok(eraser.includes('eraserReturnRef.current ='), 'activateEraser sets the return tool for every entry point')
  assert.ok(board.includes("lassoOn && inkMode === 'writing' && tool !== 'eraser' && inputActive"), 'lasso overlay only over handwriting')
  assert.ok(board.includes('lw-lasso-selection') && !board.includes('>Verschieben</button>'), 'lasso actions float at the selection, no toolbar text buttons')
  assert.ok(!/<button[^>]*onClick=\{\(\) => commitLasso\([^>]*>[A-Za-zäöü]+<\/button>/u.test(board), 'lasso actions are icon-only')
  console.log('qol night pen 3: ok')
} finally {
  await server.close()
}
