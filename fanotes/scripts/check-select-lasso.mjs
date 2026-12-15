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

const near = (actual, expected) => Math.abs(actual - expected) < 1e-9
const remember = (strokes) => strokes.map((stroke) => stroke.points.map((point) => ({ x: point.x, y: point.y })))

try {
  const lasso = await server.ssrLoadModule('/src/lib/inkLasso.ts')
  const select = await server.ssrLoadModule('/src/lib/inkSelect.ts')

  const loop = [
    { x: 0.2, y: 0.2 },
    { x: 0.6, y: 0.2 },
    { x: 0.6, y: 0.6 },
    { x: 0.2, y: 0.6 },
  ]
  const inside = { id: 'inside', points: [{ x: 0.35, y: 0.35 }, { x: 0.45, y: 0.5 }] }
  const crossing = { id: 'crossing', points: [{ x: 0.05, y: 0.4 }, { x: 0.9, y: 0.4 }] }
  const partial = {
    id: 'partial',
    points: [
      { x: 0.4, y: 0.4 },
      { x: 0.75, y: 0.4 },
      { x: 0.8, y: 0.42 },
      { x: 0.82, y: 0.44 },
      { x: 0.84, y: 0.46 },
    ],
  }
  const outside = { id: 'outside', points: [{ x: 0.05, y: 0.05 }, { x: 0.1, y: 0.08 }] }
  const strokes = [inside, crossing, partial, outside]

  assert.equal(lasso.pointInPolygon(crossing.points[0], loop), false)
  assert.equal(lasso.pointInPolygon(crossing.points[1], loop), false)
  assert.equal(lasso.strokeMostlyInside(crossing, loop), false)
  assert.equal(lasso.strokeMostlyInside(partial, loop), false, 'a minority of the stroke is inside')
  assert.equal(lasso.strokesInsideLasso(strokes, loop).includes(1), false)
  assert.equal(lasso.strokesInsideLasso(strokes, loop).includes(2), false)

  const indexes = lasso.strokesTouchingLasso(strokes, loop)
  assert.deepEqual(indexes, [0, 1, 2])
  assert.equal(indexes.includes(3), false)

  const rightEdgeCloses = [
    { x: 0.6, y: 0.2 },
    { x: 0.2, y: 0.2 },
    { x: 0.2, y: 0.6 },
    { x: 0.6, y: 0.6 },
  ]
  const touchClose = { id: 'close', points: [{ x: 0.8, y: 0.4 }, { x: 0.6, y: 0.4 }] }
  const missClose = { id: 'miss', points: [{ x: 0.8, y: 0.4 }, { x: 0.7, y: 0.4 }] }
  assert.equal(lasso.pointInPolygon(touchClose.points[0], rightEdgeCloses), false)
  assert.equal(lasso.pointInPolygon(touchClose.points[1], rightEdgeCloses), false)
  assert.deepEqual(lasso.strokesTouchingLasso([touchClose, missClose], rightEdgeCloses), [0])

  const dx = 0.02
  const dy = 0.01

  const beforeMove = remember(strokes)
  const undoMove = select.inkEditUndoSnapshot(strokes)
  const moved = select.moveInkSelection(strokes, indexes, dx, dy)
  assert.equal(moved[3], outside)
  for (const index of indexes) {
    for (let point = 0; point < strokes[index].points.length; point += 1) {
      assert.ok(near(moved[index].points[point].x, strokes[index].points[point].x + dx))
      assert.ok(near(moved[index].points[point].y, strokes[index].points[point].y + dy))
    }
  }
  assert.deepEqual(remember(undoMove), beforeMove)

  const box = { x: 0.2, y: 0.3, width: 0.4, height: 0.2 }
  const nearRect = (actual, expected, message) => {
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(near(actual[key], expected[key]), `${message}: ${key} ${actual[key]} != ${expected[key]}`)
  }
  const resize = (handle, dx, dy, options) => select.resizeInkRect(box, handle, dx, dy, options)
  // Shift (freeStretch) is the old free resize.
  const free = (handle, dx, dy) => resize(handle, dx, dy, { freeStretch: true })
  // By default every grip scales evenly: one factor for both axes.
  // A side grip moves its edge by the pointer delta measured against the LONGER side of the box (page pixels): the
  // opposite side stays and the box stays centred on the other axis. This 0.4 x 0.2 box (pageAspect 1) is wide, so
  // e/w follow the pointer and n/s move their edge by half the pointer delta.
  for (const [side, dx, dy, factor, expected] of [
    ['e', 0.1, 0.3, 1.25, { x: 0.2, y: 0.275, width: 0.5, height: 0.25 }],
    ['w', -0.2, -0.3, 1.5, { x: 0, y: 0.25, width: 0.6, height: 0.3 }],
    ['n', 0.3, -0.1, 1.25, { x: 0.15, y: 0.25, width: 0.5, height: 0.25 }],
    ['s', -0.3, -0.2, 0.5, { x: 0.3, y: 0.3, width: 0.2, height: 0.1 }],
  ]) {
    const step = resize(side, dx, dy, { pageAspect: 1 })
    assert.ok(near(step.scaleX, factor) && near(step.scaleY, factor), `${side} scales both axes evenly: ${JSON.stringify(step)}`)
    nearRect(step.rect, expected, `${side} even`)
    const centre = side === 'e' || side === 'w' ? [step.rect.y + step.rect.height / 2, box.y + box.height / 2] : [step.rect.x + step.rect.width / 2, box.x + box.width / 2]
    assert.ok(near(centre[0], centre[1]), `${side} keeps the other axis centred`)
    assert.ok(side === 'e' || side === 'w' ? near(step.anchorY, 0.4) : near(step.anchorX, 0.4), `${side} scales the other axis around the centre`)
  }
  // Corners are even by default too: the pointer is projected onto the diagonal.
  for (const corner of ['se', 'sw', 'ne', 'nw']) {
    const step = resize(corner, 0.2, 0.05, { pageAspect: 1 })
    assert.ok(near(step.scaleX, step.scaleY), `${corner} keeps the proportions by default: ${JSON.stringify(step)}`)
    assert.ok(near(step.rect.width / step.rect.height, 2), `${corner} keeps the 2:1 box`)
  }
  const locked = resize('se', 0.2, 0, { pageAspect: 1 })
  assert.ok(near(locked.scaleX, locked.scaleY) && locked.scaleX > 1, `a corner keeps the proportions ${JSON.stringify(locked)}`)

  // Shift: every corner follows the pointer on both axes; the opposite corner stays where it was.
  for (const [corner, dx, dy, expected] of [
    ['se', 0.2, 0.02, { x: 0.2, y: 0.3, width: 0.6, height: 0.22 }],
    ['sw', -0.1, 0.1, { x: 0.1, y: 0.3, width: 0.5, height: 0.3 }],
    ['ne', 0.1, -0.2, { x: 0.2, y: 0.1, width: 0.5, height: 0.4 }],
    ['nw', 0.1, 0.02, { x: 0.3, y: 0.32, width: 0.3, height: 0.18 }],
  ]) nearRect(free(corner, dx, dy).rect, expected, `Shift ${corner}`)
  // Shift: side grips change one axis only, whatever the pointer does on the other.
  for (const [side, dx, dy, expected] of [
    ['e', 0.1, 0.3, { x: 0.2, y: 0.3, width: 0.5, height: 0.2 }],
    ['w', -0.1, -0.3, { x: 0.1, y: 0.3, width: 0.5, height: 0.2 }],
    ['n', 0.3, -0.1, { x: 0.2, y: 0.2, width: 0.4, height: 0.3 }],
    ['s', -0.3, 0.05, { x: 0.2, y: 0.3, width: 0.4, height: 0.25 }],
  ]) {
    const step = free(side, dx, dy)
    nearRect(step.rect, expected, `Shift ${side}`)
    assert.ok(side === 'e' || side === 'w' ? near(step.scaleY, 1) : near(step.scaleX, 1), `Shift ${side} keeps the other axis`)
  }
  assert.deepEqual([...select.INK_SELECT_HANDLES].sort(), ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w'])
  nearRect(free('nw', -0.1, -0.052).rect, { x: 0.098, y: 0.249, width: 0.502, height: 0.251 }, 'a free diagonal drag snaps to the proportions')

  // Thin selections (#1933): one line of handwriting, 0.6 page wide and 0.02 page high, on an A4 page (default aspect).
  // A grip on the short axis takes its sensitivity from the long side: a 5 px drag no longer makes the line 25% longer.
  const line = { x: 0.2, y: 0.3, width: 0.6, height: 0.02 }
  const px = 1 / 900
  const pxY = 1 / 1273
  for (const [drag, limit] of [[5, 1.01], [15, 1.03]]) {
    const down = select.resizeInkRect(line, 's', 0, drag * pxY)
    assert.ok(down.scaleX > 1 && down.scaleX < limit && near(down.scaleX, down.scaleY), `a ${drag} px drag on the short axis scales the line gently: ${JSON.stringify(down)}`)
    // The factor comes from the long side in the same physical units: 1 + delta / width.
    assert.ok(near(down.scaleX, 1 + drag * px / 0.6), `the factor follows the long side: ${down.scaleX}`)
    // The edge moves less than the pointer, but it moves.
    const edgeMoved = (down.rect.y + down.rect.height - (line.y + line.height)) * 1273
    assert.ok(edgeMoved > 0 && edgeMoved < drag, `the short-axis edge moves less than the pointer: ${edgeMoved} px`)
    const up = select.resizeInkRect(line, 'n', 0, -drag * pxY)
    assert.ok(near(up.scaleX, down.scaleX) && near(up.scaleY, down.scaleY), 'n and s scale alike')
  }
  // On the long axis nothing changed: the edge follows the pointer.
  const along = select.resizeInkRect(line, 'e', 30 * px, 0)
  assert.ok(near(along.rect.x + along.rect.width, line.x + line.width + 30 * px) && near(along.scaleX, 1 + 30 * px / 0.6), `the long-axis edge follows the pointer: ${JSON.stringify(along)}`)
  // A tall thin selection (a column): the vertical grips follow the pointer, the side grips are the gentle ones.
  const column = { x: 0.5, y: 0.2, width: 0.02, height: 0.5 }
  const tall = select.resizeInkRect(column, 's', 0, 0.1)
  assert.ok(near(tall.rect.y + tall.rect.height, 0.8) && near(tall.scaleY, 1.2), `the long vertical axis follows the pointer: ${JSON.stringify(tall)}`)
  const sideways = select.resizeInkRect(column, 'e', 0.02, 0)
  assert.ok(near(sideways.scaleX, 1 + 0.02 / (0.5 * 1273 / 900)) && sideways.scaleX < 1.03, `a column's side grip takes the long (vertical) side in page pixels: ${sideways.scaleX}`)
  // The square case is unchanged: both sides are the long side.
  assert.ok(near(select.resizeInkRect({ x: 0.2, y: 0.2, width: 0.2, height: 0.2 * 900 / 1273 }, 's', 0, 0.05).scaleY, 1 + 0.05 / (0.2 * 900 / 1273)), 'a square box follows the pointer on both axes')
  // The page edges and the minimum size still hold on the short axis.
  const tiny = select.resizeInkRect(line, 'n', 0, 5)
  assert.ok(tiny.rect.width >= 0.004 - 1e-12 && tiny.rect.height >= 0.004 - 1e-12 && tiny.rect.y >= -1e-9 && tiny.rect.y + tiny.rect.height <= 8 + 1e-9, `a short-axis drag stays on the page: ${JSON.stringify(tiny)}`)
  const huge = select.resizeInkRect(line, 's', 0, 7)
  assert.ok(huge.rect.x >= -1e-9 && huge.rect.x + huge.rect.width <= 1 + 1e-9, `a short-axis drag stays on the page: ${JSON.stringify(huge)}`)

  // Even: past the opposite side only the dragged axis mirrors (a flip, never a 180 degree turn); the size stays even.
  const evenFlipE = resize('e', -0.6, 0)
  assert.ok(near(evenFlipE.scaleX, -0.5) && near(evenFlipE.scaleY, 0.5), `e past the left side flips x only: ${JSON.stringify(evenFlipE)}`)
  nearRect(evenFlipE.rect, { x: 0, y: 0.35, width: 0.2, height: 0.1 }, 'the evenly mirrored box grows left and stays centred')
  const evenFlipN = resize('n', 0, 1, { pageAspect: 1 })
  assert.ok(near(evenFlipN.scaleX, 1.5) && near(evenFlipN.scaleY, -1.5) && near(evenFlipN.anchorY, 0.5), `n past the bottom flips y only: ${JSON.stringify(evenFlipN)}`)
  nearRect(evenFlipN.rect, { x: 0.1, y: 0.5, width: 0.6, height: 0.3 }, 'n past the bottom, even')
  for (const side of ['e', 'w', 'n', 's']) {
    const far = resize(side, side === 'e' ? -0.7 : side === 'w' ? 0.7 : 0, side === 's' ? -1 : side === 'n' ? 1 : 0, { pageAspect: 1 })
    const horizontal = side === 'e' || side === 'w'
    assert.ok((horizontal ? far.scaleX < 0 && far.scaleY > 0 : far.scaleY < 0 && far.scaleX > 0) && near(Math.abs(far.scaleX), Math.abs(far.scaleY)), `${side} past the opposite side flips its own axis only: ${JSON.stringify(far)}`)
  }
  const evenFlipCorner = resize('se', -0.9, -0.5, { pageAspect: 1 })
  assert.ok(evenFlipCorner.scaleX < 0 && near(evenFlipCorner.scaleX, evenFlipCorner.scaleY), 'a corner past the anchor mirrors both axes with one factor')

  // Shift: past the opposite side the box flips (negative scale) on that axis only, mirrored around the fixed side.
  const flipE = free('e', -0.6, 0)
  assert.ok(near(flipE.scaleX, -0.5) && near(flipE.scaleY, 1), `Shift e past the left side mirrors: ${JSON.stringify(flipE)}`)
  nearRect(flipE.rect, { x: 0, y: 0.3, width: 0.2, height: 0.2 }, 'the mirrored box grows to the left of the old left side')
  const flipN = free('n', 0, 0.5)
  assert.ok(near(flipN.scaleY, -1.5) && near(flipN.anchorY, 0.5), `Shift n past the bottom mirrors: ${JSON.stringify(flipN)}`)
  nearRect(flipN.rect, { x: 0.2, y: 0.5, width: 0.4, height: 0.3 }, 'Shift n past the bottom')
  const flipCorner = free('se', -0.6, 0.1)
  assert.ok(flipCorner.scaleX < 0 && flipCorner.scaleY > 0, 'a free corner mirrors only the axis it crossed')
  const flipBoth = free('se', -0.8, -0.4)
  assert.ok(flipBoth.scaleX < 0 && flipBoth.scaleY < 0, 'a free corner past the opposite corner mirrors both axes')
  // Smooth through zero, even and free: the factor shrinks to a sliver, changes sign, then grows; it never jumps.
  for (const options of [undefined, { freeStretch: true }]) {
    let previous = resize('e', 0, 0, options).scaleX
    for (let dx = -0.01; dx >= -0.8; dx -= 0.01) {
      const step = resize('e', dx, 0, options)
      const factor = step.scaleX
      assert.ok(Math.abs(factor - previous) < 0.05, `no jump at dx=${dx.toFixed(2)}: ${previous} -> ${factor}`)
      assert.ok(step.rect.width >= 0.004 - 1e-12 && step.rect.height >= 0.004 - 1e-12, 'the box never collapses to a line')
      previous = factor
    }
  }
  // The page edges limit growth in either direction.
  nearRect(free('se', 5, 0).rect, { x: 0.2, y: 0.3, width: 0.8, height: 0.2 }, 'the right page edge limits the width')
  nearRect(free('nw', 0, -5).rect, { x: 0.2, y: 0, width: 0.4, height: 0.5 }, 'the top page edge limits the height')
  nearRect(free('e', -5, 0).rect, { x: 0, y: 0.3, width: 0.2, height: 0.2 }, 'a mirrored box stops at the left page edge')
  nearRect(resize('e', 5, 0).rect, { x: 0.2, y: 0.2, width: 0.8, height: 0.4 }, 'even: the right page edge limits the shared factor')
  nearRect(resize('e', -5, 0).rect, { x: 0, y: 0.35, width: 0.2, height: 0.1 }, 'even: a mirrored box stops at the left page edge')
  // The cross axis clamps the shared factor too: a wide box near the top cannot grow taller than the page allows.
  const topBox = { x: 0.1, y: 0.05, width: 0.1, height: 0.2 }
  const crossTop = select.resizeInkRect(topBox, 'e', 0.3, 0)
  assert.ok(near(crossTop.scaleX, 1.5) && near(crossTop.scaleY, 1.5), `the top edge caps a side drag on the cross axis: ${JSON.stringify(crossTop)}`)
  nearRect(crossTop.rect, { x: 0.1, y: 0, width: 0.15, height: 0.3 }, 'the cross axis stops at the top page edge')
  const nearRight = { x: 0.7, y: 1, width: 0.2, height: 0.1 }
  const crossRight = select.resizeInkRect(nearRight, 's', 0, 0.5)
  assert.ok(near(crossRight.scaleX, 2) && near(crossRight.scaleY, 2), `the right edge caps a side drag on the cross axis: ${JSON.stringify(crossRight)}`)
  nearRect(crossRight.rect, { x: 0.6, y: 1, width: 0.4, height: 0.2 }, 'the cross axis stops at the right page edge')
  const crossBottom = select.resizeInkRect({ x: 0.4, y: 7.9, width: 0.05, height: 0.05 }, 'w', -0.2, 0)
  assert.ok(crossBottom.rect.y + crossBottom.rect.height <= 8 + 1e-9 && near(crossBottom.scaleX, crossBottom.scaleY), `the bottom page edge caps the cross axis: ${JSON.stringify(crossBottom)}`)
  // Every even result stays on the page on both axes.
  for (const handle of select.INK_SELECT_HANDLES) {
    for (const [dx, dy] of [[3, 3], [-3, -3], [3, -3], [-3, 3]]) {
      const { rect } = resize(handle, dx, dy)
      assert.ok(rect.x >= -1e-9 && rect.x + rect.width <= 1 + 1e-9 && rect.y >= -1e-9 && rect.y + rect.height <= 8 + 1e-9, `${handle} ${dx},${dy} stays on the page: ${JSON.stringify(rect)}`)
    }
  }
  // The cursor follows the flipped grip.
  assert.equal(select.inkSelectHandleCursor('se'), 'nwse-resize')
  assert.equal(select.inkSelectHandleCursor('se', -1, 1), 'nesw-resize')
  assert.equal(select.inkSelectHandleCursor('se', -1, -1), 'nwse-resize')
  assert.equal(select.inkSelectHandleCursor('ne', 1, -1), 'nwse-resize')
  assert.equal(select.inkSelectHandleCursor('e', -1, 1), 'ew-resize')
  assert.equal(select.inkSelectHandleCursor('n'), 'ns-resize')

  // Applying a resize: points map around the anchor, pen width, pressure, timing and colour stay.
  const rich = [
    { id: 'a', color: '#ff0000', baseWidth: 6, points: [{ x: 0.25, y: 0.35, t: 1, pressure: 0.2 }, { x: 0.5, y: 0.45, t: 9, pressure: 0.9 }] },
    { id: 'b', color: '#00ff00', baseWidth: 3, points: [{ x: 0.9, y: 0.9, t: 1, pressure: 0.5 }] },
  ]
  const undoScale = select.inkEditUndoSnapshot(rich)
  const beforeScale = remember(rich)
  const mirrored = select.resizeInkSelection(rich, undoScale, [0], flipE)
  assert.equal(mirrored[1], rich[1], 'unselected strokes stay the same objects')
  assert.equal(mirrored[0].color, '#ff0000')
  assert.equal(mirrored[0].baseWidth, 6)
  assert.deepEqual(mirrored[0].points.map((p) => [p.t, p.pressure]), [[1, 0.2], [9, 0.9]])
  assert.ok(near(mirrored[0].points[0].x, 0.2 - 0.05 * 0.5) && near(mirrored[0].points[1].x, 0.2 - 0.3 * 0.5), 'mirrored left of the anchor')
  assert.ok(mirrored[0].points[0].x > mirrored[0].points[1].x, 'left and right swap: the ink is mirrored')
  assert.ok(near(mirrored[0].points[0].y, 0.35) && near(mirrored[0].points[1].y, 0.45), 'a side grip keeps the other axis')
  // The next frame of the same drag starts from the untouched ink, so dragging back restores it exactly.
  // An even side flip keeps the ink upright: x mirrors, y keeps its order (scaled around the centre).
  const evenMirrored = select.resizeInkSelection(rich, undoScale, [0], evenFlipE)
  assert.ok(evenMirrored[0].points[0].x > evenMirrored[0].points[1].x, 'the even side flip mirrors left and right')
  assert.ok(evenMirrored[0].points[0].y < evenMirrored[0].points[1].y, 'the even side flip keeps top and bottom (no 180 degree turn)')
  const back = select.resizeInkSelection(mirrored, undoScale, [0], free('e', 0, 0))
  assert.deepEqual(remember(back), beforeScale)
  assert.deepEqual(remember(undoScale), beforeScale, 'the undo snapshot is not touched')
  // Mirroring twice (flip, then flip back the same way) is the identity.
  const twice = select.resizeInkSelection(mirrored, mirrored, [0], { anchorX: flipE.anchorX, anchorY: 0, scaleX: -2, scaleY: 1 })
  assert.ok(near(twice[0].points[0].x, 0.25) && near(twice[0].points[1].x, 0.5))

  const beforeCopy = remember(strokes)
  const undoCopy = select.inkEditUndoSnapshot(strokes)
  const copied = select.copyInkSelection(strokes, indexes, 0.03, 0.03)
  assert.equal(copied.strokes.length, strokes.length + indexes.length)
  assert.equal(copied.indexes.length, indexes.length)
  for (let index = 0; index < strokes.length; index += 1) assert.equal(copied.strokes[index], strokes[index])
  const duplicate = copied.strokes[copied.indexes[0]]
  assert.ok(near(duplicate.points[0].x, inside.points[0].x + 0.03))
  assert.ok(near(duplicate.points[0].y, inside.points[0].y + 0.03))
  assert.deepEqual(remember(undoCopy), beforeCopy)
  assert.equal(undoCopy.length, strokes.length)

  const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
  assert.match(board, /selectionLoopRef\.current = \[\{ x: firstPoint\.x, y: firstPoint\.y \}\]/)
  assert.match(board, /strokesTouchingLasso\(strokesRef\.current, editLoop\)/)
  assert.match(board, /selectionPurpose === 'edit'/)
  assert.match(board, /const selection = selectionBetween\(start, finalPoint/)
  assert.doesNotMatch(board, /takeInkSelection/)
  assert.match(board, /INK_SELECT_HANDLES\.map\(\(handle\) => \(\s*<i key=\{handle\} data-handle=\{handle\}/)
  assert.match(board, /copySelectedInk/)
  assert.match(board, /Auswahl duplizieren/)
  const drag = board.slice(board.indexOf('if (!drag.committed &&'), board.indexOf('onPointerUp={(event) => endInkDrag(event.currentTarget)}'))
  assert.equal((drag.match(/pushInkUndo(?:Step)?\((?:undoRef\.current,)?/g) ?? []).length, 1)
  assert.match(board, /const pushInkUndo = useCallback\(\(\) => \{\s*pushInkUndoStep\(undoRef\.current, selectionOriginRef\.current && !selectionMovedRef\.current\s*\? selectionOriginRef\.current\s*: inkEditUndoSnapshot\(strokesRef\.current\)\)/)
  // Moves are batched per frame: the drag handler queues dx/dy and flushInkMove commits them.
  assert.match(drag, /inkMovePendingRef\.current/)
  const flushMove = board.slice(board.indexOf('const flushInkMove = useCallback'), board.indexOf('const beginInkEdit = useCallback'))
  assert.match(flushMove, /commitTransformedInk\(moveInkSelection\(strokesRef\.current, selectedStrokeIndexesRef\.current, dx, dy\)\)/)
  assert.match(drag, /drag\.target = resizeInkRect\(drag\.tight, drag\.handle, dx, dy, \{\s*freeStretch: event\.shiftKey/)
  assert.match(drag, /drag\.applied = resizeInkRect\(drag\.tight, drag\.handle, dx, dy, \{\s*freeStretch: event\.shiftKey/)
  assert.doesNotMatch(board, /keepProportions/)
  assert.match(board, /title='Ziehen skaliert gleichmässig · Umschalt streckt frei · über die andere Seite hinaus spiegelt'/)
  assert.match(flushMove, /resizeInkSelection\(strokesRef\.current, drag\.base, selectedStrokeIndexesRef\.current, next\)/)
  // A resize ends with the box shrunk back around the ink; one undo step per drag (pushed once above).
  const endDrag = board.slice(board.indexOf('const endInkDrag = useCallback'), board.indexOf('const beginInkEdit = useCallback'))
  assert.match(endDrag, /boundsOfInkIndexes\(strokesRef\.current, selectedStrokeIndexesRef\.current, inkExtentOf\)/)
  assert.doesNotMatch(endDrag, /pushInkUndo(?:Step)?\(/)
  // Regression (2026.12.1-beta.4): the toolbar's Lasso button opened a second, older lasso overlay that drew a
  // dashed box with no grips and could not be dragged. The Lasso button and L must open the one selection tool.
  assert.doesNotMatch(board, /lw-lasso-layer|setLassoOn|commitLasso|lassoIndexes/)
  // The bar button is drawn from the tool table (the toolbar registry, surface `ink`).
  assert.match(board, /lasso: \{ icon: Lasso, label: 'Lasso', title: LASSO_TITLE, active: tool === 'select', onClick: toggleLasso \}/)
  const toggle = board.slice(board.indexOf('const toggleLasso = () => {'), board.indexOf('const toggleLasso = () => {') + 300)
  assert.match(toggle, /beginInkEdit\(\)/)
  assert.match(board, /toolKey === 'l'\) \{ event\.preventDefault\(\); toggleLasso\(\); return \}/)
  const copyFn = board.slice(board.indexOf('const copySelectedInk'), board.indexOf('const deleteSelectedInk'))
  assert.equal((copyFn.match(/pushInkUndo(?:Step)?\(/g) ?? []).length, 1)
  assert.match(copyFn, /copyInkSelection\(strokesRef\.current, indexes, 0\.03, 0\.03\)/)

  // Edge moves shift the whole selection: a stroke crossing the page edge is never flattened onto it.
  const edge = [{ id: 'edge', points: [{ x: 0.9, y: 0.4 }, { x: 0.95, y: 0.41 }, { x: 0.98, y: 0.42 }] }]
  const edgeShape = remember(edge)
  const pastRight = select.moveInkSelection(edge, [0], 0.1, 0)
  assert.ok(near(pastRight[0].points[2].x, 1), 'the right-most point stops at the edge')
  assert.ok(near(pastRight[0].points[0].x, 0.92) && near(pastRight[0].points[1].x, 0.97), 'the shape is kept at the edge')
  const backLeft = select.moveInkSelection(pastRight, [0], -0.1, 0)
  for (let point = 0; point < 3; point += 1) {
    assert.ok(near(backLeft[0].points[point].x, edge[0].points[point].x - 0.1 + 0.02), 'moving back keeps the gaps')
    assert.ok(near(pastRight[0].points[point].y, edgeShape[0][point].y))
  }
  assert.ok(near(backLeft[0].points[1].x - backLeft[0].points[0].x, 0.05))
  const nudged = select.moveInkSelection(edge, [0], 0.004, 0)
  assert.ok(near(nudged[0].points[2].x, 0.984) && near(nudged[0].points[0].x, 0.904), 'a nudge inside the page moves rigidly')
  const nudgedAtEdge = select.moveInkSelection(pastRight, [0], 0.004, 0)
  assert.deepEqual(remember(nudgedAtEdge), remember(pastRight), 'a nudge at the edge does not squash the stroke')
  const topEdge = select.moveInkSelection(edge, [0], 0, -1)
  assert.ok(near(topEdge[0].points[0].y, 0) && near(topEdge[0].points[2].y, 0.02))
  const bottom = select.moveInkSelection(edge, [0], 0, 20)
  assert.ok(near(bottom[0].points[2].y, 8) && near(bottom[0].points[0].y, 7.98))
  const copiedEdge = select.copyInkSelection(edge, [0], 0.03, 0.03)
  const dupEdge = copiedEdge.strokes[copiedEdge.indexes[0]]
  assert.ok(near(dupEdge.points[2].x, 1) && near(dupEdge.points[1].x - dupEdge.points[0].x, 0.05), 'a duplicate at the edge keeps its shape')
  assert.ok(near(dupEdge.points[0].y, 0.43))
  // Ink that already sticks out of an old note may move back in but not further out.
  const stuck = [{ id: 'stuck', points: [{ x: 0.9, y: 0.4 }, { x: 1.2, y: 0.4 }] }]
  assert.ok(near(select.moveInkSelection(stuck, [0], 0.1, 0)[0].points[1].x, 1.2))
  assert.ok(near(select.moveInkSelection(stuck, [0], -0.1, 0)[0].points[1].x, 1.1))

  {
    // Turning the selection: four quarter turns give back the same points, pressure and width stay, and the turn is
    // measured on paper (x in page widths, y in page heights) so nothing is squashed.
    const aspect = 1273 / 900
    const word = [
      { id: 'w1', baseWidth: 6, points: [{ x: 0.3, y: 0.3, pressure: 0.2, t: 1 }, { x: 0.4, y: 0.32, pressure: 0.8, t: 9 }] },
      { id: 'w2', baseWidth: 3, points: [{ x: 0.35, y: 0.28, pressure: 0.5, t: 12 }, { x: 0.36, y: 0.35, pressure: 0.6, t: 20 }] },
      { id: 'other', points: [{ x: 0.8, y: 0.8 }] },
    ]
    const pivot = { x: 0.35, y: 0.315 }
    let turning = word
    for (let quarter = 0; quarter < 4; quarter += 1) {
      const plan = select.planInkRotation(turning, [0, 1], pivot.x, pivot.y, 90, aspect)
      assert.ok(plan && plan.dx === 0 && plan.dy === 0, 'a quarter turn in the middle of the page needs no shift')
      turning = select.rotateInkSelection(turning, turning, [0, 1], plan, aspect)
      if (quarter === 0) {
        // Clockwise on screen: the point right of the pivot goes below it, by the same distance on paper.
        const right = turning[0].points[1]
        assert.ok(near(right.x, pivot.x - (0.32 - pivot.y) * aspect), 'x after a quarter turn')
        assert.ok(near((right.y - pivot.y) * aspect, 0.4 - pivot.x), 'y after a quarter turn is aspect-correct')
        const lengthBefore = Math.hypot(0.1, 0.02 * aspect)
        const p0 = turning[0].points[0]
        assert.ok(near(Math.hypot(right.x - p0.x, (right.y - p0.y) * aspect), lengthBefore), 'a turn keeps the length on paper')
        assert.equal(turning[2], word[2], 'unselected strokes stay the same objects')
      }
    }
    for (let index = 0; index < 2; index += 1) {
      word[index].points.forEach((point, k) => {
        const back = turning[index].points[k]
        assert.ok(near(back.x, point.x) && near(back.y, point.y), 'four quarter turns give back the points')
        assert.equal(back.pressure, point.pressure)
        assert.equal(back.t, point.t)
      })
      assert.equal(turning[index].baseWidth, word[index].baseWidth)
    }
    const half = select.rotateInkSelection(word, word, [0, 1], select.planInkRotation(word, [0, 1], pivot.x, pivot.y, 180, aspect), aspect)
    const ninety = select.rotateInkSelection(word, word, [0, 1], select.planInkRotation(word, [0, 1], pivot.x, pivot.y, 90, aspect), aspect)
    const twoQuarters = select.rotateInkSelection(ninety, ninety, [0, 1], select.planInkRotation(ninety, [0, 1], pivot.x, pivot.y, 90, aspect), aspect)
    assert.ok(half[0].points.every((point, k) => near(point.x, twoQuarters[0].points[k].x) && near(point.y, twoQuarters[0].points[k].y)), 'two quarter turns make a half turn')
    const back = select.rotateInkSelection(ninety, ninety, [0, 1], select.planInkRotation(ninety, [0, 1], pivot.x, pivot.y, -90, aspect), aspect)
    assert.ok(back[1].points.every((point, k) => near(point.x, word[1].points[k].x) && near(point.y, word[1].points[k].y)), '-90 undoes 90')
    // A free angle keeps distances on paper too.
    const free = select.rotateInkSelection(word, word, [0], select.planInkRotation(word, [0], pivot.x, pivot.y, 37, aspect), aspect)
    const paperLength = (stroke) => Math.hypot(stroke.points[1].x - stroke.points[0].x, (stroke.points[1].y - stroke.points[0].y) * aspect)
    assert.ok(near(paperLength(free[0]), paperLength(word[0])), 'a free turn keeps the length on paper')
    // Clamp: a turn that pushes ink over an edge shifts the whole selection back, without squashing it.
    const atEdge = [{ id: 'bar', points: [{ x: 0.9, y: 0.02 }, { x: 0.98, y: 0.02 }] }]
    const edgePlan = select.planInkRotation(atEdge, [0], 0.94, 0.02, 90, aspect)
    assert.ok(edgePlan && edgePlan.dy > 0 && edgePlan.dx === 0, 'a turn over the top edge shifts down')
    const edgeTurned = select.rotateInkSelection(atEdge, atEdge, [0], edgePlan, aspect)
    const ys = edgeTurned[0].points.map((point) => point.y)
    assert.ok(near(Math.min(...ys), 0), 'the shifted selection touches the edge')
    assert.ok(near((Math.max(...ys) - Math.min(...ys)) * aspect, 0.08), 'the turned bar keeps its length (not squashed)')
    assert.ok(edgeTurned[0].points.every((point) => near(point.x, 0.94)))
    // A selection that cannot fit the page width once turned is refused.
    const tall = [{ id: 'tall', points: [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 1.5 }] }]
    assert.equal(select.planInkRotation(tall, [0], 0.5, 1, 90, aspect), null)
    // A symbol or figure stamp turns with the ink; a function graph keeps its axes upright.
    const stamps = [
      { id: 'star', symbolId: 'star', symbolRotation: 170, points: [{ x: 0.5, y: 0.5 }] },
      { id: 'fig', figureId: 'triangle', points: [{ x: 0.6, y: 0.5 }] },
      { id: 'graph', graphExpression: 'x', symbolRotation: 0, points: [{ x: 0.55, y: 0.6 }] },
    ]
    const turnedStamps = select.rotateInkSelection(stamps, stamps, [0, 1, 2], select.planInkRotation(stamps, [0, 1, 2], 0.55, 0.55, 30, aspect), aspect)
    assert.equal(turnedStamps[0].symbolRotation, -160, 'stamp rotation wraps into -180..180')
    assert.equal(turnedStamps[1].symbolRotation, 30)
    assert.equal(turnedStamps[2].symbolRotation, 0)
    assert.equal(select.snapInkAngle(22), 15)
    assert.equal(select.snapInkAngle(23), 30)
    assert.equal(select.snapInkAngle(-176), 180)
    assert.equal(select.normalizeInkAngle(270), -90)
    // The board turns about the middle of the box that includes a figure's drawn extent. Android computes the same
    // pivot and points (SelectionRotateTest.aFigureTurnsAboutTheSameBoxAsOnTheDesktop pins these numbers).
    const stampModule = await server.ssrLoadModule('/src/lib/inkStamp.ts')
    const withFigure = [
      { points: [{ x: 0.30, y: 0.30 }, { x: 0.42, y: 0.33 }], baseWidth: 4 },
      { points: [{ x: 0.5, y: 0.36 }], baseWidth: 120, symbolRotation: 30, figureLineWidth: 3, figureId: 'triangle',
        figurePaths: ['M4 12a8 8 0 1 0 16 0', 'M3 3C6 9 18 9 21 3', 'M2 20Q12 14 22 21', 'M5 5h4v6H5z'] },
    ]
    const figureBox = select.boundsOfInkIndexes(withFigure, [0, 1], (stroke) => stampModule.inkStampExtent(stroke, { width: 900, height: 1273 }))
    const pivotX = figureBox.x + figureBox.width / 2
    const pivotY = figureBox.y + figureBox.height / 2
    assert.ok(Math.abs(pivotX - 0.4349839684279443) < 1e-12 && Math.abs(pivotY - 0.355715295824941) < 1e-12, `pivot ${pivotX},${pivotY}`)
    const figureTurned = select.rotateInkSelection(withFigure, withFigure, [0, 1], select.planInkRotation(withFigure, [0, 1], pivotX, pivotY, 90, aspect), aspect)
    const pinned = [[[0.5137901590781109, 0.2602827965435978], [0.47135682574477744, 0.34512175962293795]], [[0.4289234924114442, 0.40168106834249806]]]
    pinned.forEach((points, index) => points.forEach(([x, y], k) => {
      assert.ok(Math.abs(figureTurned[index].points[k].x - x) < 1e-12 && Math.abs(figureTurned[index].points[k].y - y) < 1e-12, 'figure turn matches Android')
    }))
    assert.equal(figureTurned[1].symbolRotation, 120)
    assert.ok(near(select.inkAngleAt(0.6, 0.5, 0.5, 0.5, aspect), 0) && near(select.inkAngleAt(0.5, 0.6, 0.5, 0.5, aspect), 90))
  }

  // Figures from the figure library (and art symbols, graphs) are stamps: ONE point drawn at a size (`baseWidth`
  // source px, a 24x24 icon box), with a line of `figureLineWidth` page units. Regression (owner, 2026-12-10):
  // the grips only moved that point, so a figure never got bigger or smaller, and the box hugged its centre point.
  const stamp = await server.ssrLoadModule('/src/lib/inkStamp.ts')
  const figures = await server.ssrLoadModule('/src/lib/mathFigures.ts')
  const page = { width: 900, height: 1273 }
  const square = {
    id: 'square-figure',
    purpose: 'art',
    points: [{ x: 0.5, y: 0.5, t: 0, pressure: 0.5 }],
    baseWidth: 72,
    figureId: 'square',
    figureLineWidth: 5,
    figurePaths: figures.mathFigurePaths('square', {}),
    symbolRotation: 0,
  }
  const extentOf = (stroke) => stamp.inkStampExtent(stroke, page)
  const drawn = extentOf(square)
  const half = 36 / 900
  // The square's paths sit 1.7 icon units inside the 24 box; the line pads half its width.
  assert.ok(drawn.maxX - drawn.minX > half * 1.6 && drawn.maxX - drawn.minX < half * 2.1, `figure width ${drawn.maxX - drawn.minX}`)
  assert.ok(Math.abs((drawn.minX + drawn.maxX) / 2 - 0.5) < 1e-6 && Math.abs((drawn.minY + drawn.maxY) / 2 - 0.5) < 1e-6)
  assert.ok(near((drawn.maxY - drawn.minY) * 1273, (drawn.maxX - drawn.minX) * 900), 'a square figure is square on the page')
  // The selection box covers the figure's drawing, not a few pixels around its point.
  const figureBox = select.boundsOfInkIndexes([square], [0], extentOf)
  assert.ok(figureBox.x <= drawn.minX && figureBox.x + figureBox.width >= drawn.maxX, 'box spans the figure width')
  assert.ok(figureBox.y <= drawn.minY && figureBox.y + figureBox.height >= drawn.maxY, 'box spans the figure height')
  assert.ok(figureBox.width * 900 > 60, `the box is as wide as the figure (${figureBox.width * 900}px)`)
  // A turned figure: a square at 45 degrees reaches sqrt(2) further.
  const turned = extentOf({ ...square, symbolRotation: 45 })
  assert.ok(Math.abs((turned.maxX - turned.minX) / (drawn.maxX - drawn.minX) - Math.SQRT2) < 0.08, 'rotation widens the box')
  // A symbol stamp only carries its id: the board passes its catalogue paths; without them the whole icon box counts.
  const star = { id: 'star', purpose: 'art', points: [{ x: 0.3, y: 0.3 }], baseWidth: 48, symbolId: 'star', symbolRotation: 0 }
  const starBox = stamp.inkStampExtent(star, page)
  assert.ok(near((starBox.maxX - starBox.minX) * 900, 48 + 1.75 * 2), 'an unknown symbol counts its whole icon box')
  const circle = stamp.inkStampExtent(star, page, ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z'])
  assert.ok(Math.abs((circle.maxX - circle.minX) * 900 - (20 + 1.75) * 2) < 0.05, 'an arc path is walked, not guessed')
  assert.equal(stamp.inkStampExtent({ id: 'ink', points: [{ x: 0.1, y: 0.1 }], baseWidth: 3 }, page), null)

  // Scaling a figure changes its drawn size: baseWidth and the line scale with the factor around the grip's anchor.
  const writing = { id: 'writing', purpose: 'handwriting', baseWidth: 3, points: [{ x: 0.4, y: 0.4 }, { x: 0.45, y: 0.46 }] }
  const mixed = [writing, square]
  const mixedBefore = JSON.stringify(mixed)
  const mixedBox = select.boundsOfInkIndexes(mixed, [0, 1], extentOf)
  const grow = select.resizeInkRect(mixedBox, 'se', mixedBox.width, mixedBox.height * 3)
  assert.ok(near(grow.scaleX, grow.scaleY) && grow.scaleX > 1.5, `corner grip scales evenly (${grow.scaleX})`)
  const grown = select.resizeInkSelection(mixed, mixed, [0, 1], grow)
  const factor = grow.scaleX
  assert.ok(near(grown[1].baseWidth, 72 * factor), `figure size follows the grip: ${grown[1].baseWidth}`)
  assert.ok(Math.abs(grown[1].figureLineWidth - 5 * factor) <= 0.125, 'the line grows with the figure')
  assert.ok(near(grown[0].baseWidth, 3 * factor), 'an even scale takes the handwriting pen width along (a bigger word is not thinner)')
  // Same origin for the whole selection: the figure's centre and the handwriting map around one anchor.
  for (const [before, after] of [[writing.points[0], grown[0].points[0]], [square.points[0], grown[1].points[0]]]) {
    assert.ok(near(after.x, grow.anchorX + (before.x - grow.anchorX) * factor))
    assert.ok(near(after.y, grow.anchorY + (before.y - grow.anchorY) * factor))
  }
  // The figure's drawn box grows with the selection box: its edges map like points would.
  const grownDrawn = extentOf(grown[1])
  assert.ok(Math.abs(grownDrawn.maxX - (grow.anchorX + (drawn.maxX - grow.anchorX) * factor)) < 0.0015, 'right edge follows')
  assert.ok(Math.abs(grownDrawn.minX - (grow.anchorX + (drawn.minX - grow.anchorX) * factor)) < 0.0015, 'left edge follows')
  // Undo: the drag always starts from its base; the base (the undo snapshot) is untouched and a factor of 1 restores it.
  assert.equal(JSON.stringify(mixed), mixedBefore, 'the base strokes are never mutated')
  const backToOne = select.resizeInkSelection(grown, mixed, [0, 1], { anchorX: grow.anchorX, anchorY: grow.anchorY, scaleX: 1, scaleY: 1 })
  assert.equal(JSON.stringify(backToOne), mixedBefore, 'dragging back restores the figure exactly')
  const undoShot = select.inkEditUndoSnapshot(mixed)
  const shrunk = select.resizeInkSelection(mixed, mixed, [1], { anchorX: 0.5, anchorY: 0.5, scaleX: 0.5, scaleY: 0.5 })
  assert.ok(near(shrunk[1].baseWidth, 36) && near(shrunk[1].points[0].x, 0.5))
  assert.equal(undoShot[1].baseWidth, 72, 'the undo snapshot keeps the old size')
  // Sizes stay inside the loader's bounds (a figure up to 320, a symbol up to 180).
  assert.equal(select.resizeInkSelection([square], [square], [0], { anchorX: 0, anchorY: 0, scaleX: 9, scaleY: 9 })[0].baseWidth, 320)
  assert.equal(select.resizeInkSelection([star], [star], [0], { anchorX: 0, anchorY: 0, scaleX: 9, scaleY: 9 })[0].baseWidth, 180)
  // Free stretch: a stamp is drawn into a square, so it scales evenly by the mean factor.
  const stretched = select.resizeInkSelection([square], [square], [0], { anchorX: 0.4, anchorY: 0.4, scaleX: 3, scaleY: 1 })
  assert.ok(near(stretched[0].baseWidth, 144) && near(stretched[0].points[0].x, 0.7) && near(stretched[0].points[0].y, 0.5))
  // Mirroring: past the opposite corner is a half turn; one axis flips the angle (no mirror field exists).
  const tilted = { ...square, symbolRotation: 30 }
  const through = select.resizeInkSelection([tilted], [tilted], [0], { anchorX: 0.6, anchorY: 0.6, scaleX: -1, scaleY: -1 })[0]
  assert.equal(through.symbolRotation, -150)
  assert.ok(near(through.baseWidth, 72) && near(through.points[0].x, 0.7) && near(through.points[0].y, 0.7))
  assert.equal(select.resizeInkSelection([tilted], [tilted], [0], { anchorX: 0.6, anchorY: 0, scaleX: -1, scaleY: 1 })[0].symbolRotation, -30)
  assert.equal(select.resizeInkSelection([tilted], [tilted], [0], { anchorX: 0, anchorY: 0.6, scaleX: 1, scaleY: -2 })[0].symbolRotation, 150)
  const graphStamp = { id: 'graph', purpose: 'art', points: [{ x: 0.5, y: 0.5 }], baseWidth: 100, graphExpression: 'x', graphPaths: ['M2 22L22 2'], symbolRotation: 0, figureLineWidth: 2 }
  assert.equal(select.resizeInkSelection([graphStamp], [graphStamp], [0], { anchorX: 0.6, anchorY: 0.6, scaleX: -1, scaleY: -1 })[0].symbolRotation, 0, 'a graph keeps its fixed turn')
  // The board hands the stamp extents to the selection box and the drag bitmap.
  assert.match(board, /boundsOfInkIndexes\(strokesRef\.current, loopIndexes, inkExtentOf\)/)
  assert.match(board, /extentOf: \(stroke: InkStroke\) => inkExtentOf\(stroke\)/)

  console.log(JSON.stringify({
    indexes,
    moved: moved[0].points[0],
    mirrored: mirrored[0].points[0],
    copies: copied.strokes.length,
  }))
  console.log('select-lasso ok')
} finally {
  await server.close()
}
