import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root,
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const pc = await server.ssrLoadModule('/src/lib/pointCanvas.ts')
  let drawing = pc.emptyPointDrawing('square', 4)
  let pen = { lifted: true }
  const tap = (col, row) => ({ drawing, pen } = pc.tapDot(drawing, pen, { col, row }))

  // Tapping connects from the last dot.
  tap(0, 0); tap(4, 0); tap(4, 4)
  assert.equal(drawing.paths.length, 1)
  assert.equal(pc.pointDrawingSegmentCount(drawing), 2)
  assert.deepEqual(pc.activeDot(drawing, pen), { col: 4, row: 4 })

  // Tapping the first dot closes the polygon and lifts the pen.
  tap(0, 0)
  assert.equal(pen.lifted, true)
  assert.equal(pc.activeDot(drawing, pen), null)
  assert.equal(pc.pointDrawingSegmentCount(drawing), 3)

  // The next tap starts a new line.
  tap(2, 2); tap(2, 3)
  assert.equal(drawing.paths.length, 2)
  // Tapping the last dot again lifts the pen.
  tap(2, 3)
  assert.equal(pen.lifted, true)
  // A lone dot that is lifted is dropped, not kept as a stray point.
  tap(1, 1); tap(1, 1)
  assert.equal(drawing.paths.length, 2)
  // Dots off the grid are ignored.
  tap(9, 9)
  assert.equal(drawing.paths.length, 2)

  // Undo removes the last dot; a line without a segment disappears.
  ;({ drawing, pen } = pc.undoDot(drawing))
  assert.equal(drawing.paths.length, 1)
  ;({ drawing, pen } = pc.undoDot(drawing))
  assert.equal(pc.pointDrawingSegmentCount(drawing), 2)
  assert.equal(pen.lifted, false)

  // Page polylines: centred on the tap, one grid gap = size / cells, corners kept exactly.
  const square = pc.tapDot(pc.tapDot(pc.tapDot(pc.emptyPointDrawing('square', 4), { lifted: true }, { col: 0, row: 0 }).drawing, { lifted: false }, { col: 2, row: 0 }).drawing, { lifted: false }, { col: 2, row: 2 }).drawing
  const lines = pc.pointDrawingPolylines(square, { x: 100, y: 200 }, 80, 4)
  assert.equal(lines.length, 1)
  const line = lines[0]
  assert.deepEqual(line[0], { x: 80, y: 180 })
  assert.ok(line.some((p) => Math.abs(p.x - 120) < 1e-9 && Math.abs(p.y - 180) < 1e-9), 'corner kept')
  assert.deepEqual(line.at(-1), { x: 120, y: 220 })
  for (let i = 1; i < line.length; i += 1) assert.ok(Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y) <= 4 + 1e-9)

  // Isometric grid: neighbours form an equilateral triangle; shifted rows have one dot fewer.
  const a = pc.dotPosition('iso', { col: 0, row: 0 })
  const b = pc.dotPosition('iso', { col: 1, row: 0 })
  const c = pc.dotPosition('iso', { col: 0, row: 1 })
  assert.ok(Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - 1) < 1e-9)
  assert.ok(Math.abs(Math.hypot(c.x - a.x, c.y - a.y) - 1) < 1e-9)
  assert.ok(Math.abs(Math.hypot(c.x - b.x, c.y - b.y) - 1) < 1e-9)
  const iso = pc.gridDots('iso', 4)
  assert.equal(iso.filter((d) => d.row === 1).length, 4)
  assert.equal(iso.filter((d) => d.row === 0).length, 5)
  for (const dot of iso) {
    const p = pc.dotPosition('iso', dot)
    assert.ok(p.x <= 4 && p.y <= 4)
  }

  // Changing density keeps lines that still fit; reshape to another kind alone gives an empty drawing.
  assert.equal(pc.reshapePointDrawing(square, 'square', 8).paths.length, 1)
  assert.equal(pc.reshapePointDrawing(drawing, 'square', 4).paths.length, drawing.paths.length)
  assert.equal(pc.reshapePointDrawing(square, 'iso', 4).paths.length, 0)

  // Switching the grid kind never discards the drawing: it is stashed per kind and restored exactly.
  const toIso = pc.switchPointGrid(square, {}, 'iso', 8)
  assert.equal(toIso.drawing.grid, 'iso')
  assert.equal(pc.pointDrawingIsEmpty(toIso.drawing), true)
  assert.equal(toIso.stash.square, square)
  const back = pc.switchPointGrid(toIso.drawing, toIso.stash, 'square', 8)
  assert.deepEqual(back.drawing, square)
  assert.equal(back.drawing.cells, square.cells)
  const isoTapped = pc.tapDot(pc.tapDot(toIso.drawing, { lifted: true }, { col: 0, row: 0 }).drawing, { lifted: false }, { col: 1, row: 0 }).drawing
  const isoStashed = pc.switchPointGrid(isoTapped, toIso.stash, 'square', 5)
  assert.deepEqual(isoStashed.drawing, square)
  const isoAgain = pc.switchPointGrid(isoStashed.drawing, isoStashed.stash, 'iso', 5)
  assert.deepEqual(isoAgain.drawing, isoTapped)
  // Undo works on the restored drawing only.
  assert.deepEqual(pc.undoDot(isoAgain.drawing).drawing.paths, [])
  assert.deepEqual(pc.switchPointGrid(square, {}, 'iso', 99).drawing.cells, pc.POINT_GRID_CELLS_MAX)
  // Same kind: density change behaves as before and leaves the stash alone.
  const dense = pc.switchPointGrid(square, { iso: toIso.drawing }, 'square', 4)
  assert.equal(dense.drawing.paths.length, drawing.paths.length)
  assert.equal(dense.stash.iso, toIso.drawing)
  assert.equal(pc.clampPointGridCells(99), pc.POINT_GRID_CELLS_MAX)
  assert.equal(pc.clampPointGridCells('x'), pc.POINT_GRID_CELLS_DEFAULT)

  const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
  assert.match(board, /showFigureGroup\('points'\)/u)
  assert.match(board, /figureGroup === 'points' && tool === 'pen' && !pointerEraser/u)
  console.log('point canvas ok')
} finally {
  await server.close()
}
