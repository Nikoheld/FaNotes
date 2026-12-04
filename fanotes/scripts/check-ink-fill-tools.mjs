// Fill insertion order, raster window math, fill paint rule, midpoint snapping, palette migration, laser trail.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const insert = await server.ssrLoadModule('/src/lib/inkFillInsert.ts')
  const mid = await server.ssrLoadModule('/src/lib/inkMidpoint.ts')
  const palette = await server.ssrLoadModule('/src/lib/inkPalette.ts')
  const laser = await server.ssrLoadModule('/src/lib/laserPointer.ts')
  const paint = await server.ssrLoadModule('/src/lib/inkStrokePaint.ts')

  const box = (x0, y0, x1, y1, extra = {}) => ({ points: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], ...extra })
  const fillBox = (name, x0, y0, x1, y1) => box(x0, y0, x1, y1, { brush: 'fill', name })
  const ink = (name) => ({ name, brush: 'fineliner', points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] })

  // Order: fills below ink, newer fills above older fills.
  let list = [ink('a'), ink('b')]
  list = insert.insertFillStroke(list, fillBox('f1', 0.1, 0.1, 0.3, 0.3))
  assert.deepEqual(list.map((s) => s.name), ['f1', 'a', 'b'])
  list = insert.insertFillStroke(list, fillBox('f2', 0.5, 0.5, 0.8, 0.8))
  assert.deepEqual(list.map((s) => s.name), ['f1', 'f2', 'a', 'b'])
  // Re-fill of the same area replaces instead of stacking (IoU 0.9 of the box).
  list = insert.insertFillStroke(list, fillBox('f1b', 0.1, 0.1, 0.3, 0.3))
  assert.deepEqual(list.map((s) => s.name), ['f2', 'f1b', 'a', 'b'])
  // A clearly different overlapping fill stays.
  list = insert.insertFillStroke(list, fillBox('f3', 0.1, 0.1, 0.6, 0.6))
  assert.equal(list.filter((s) => s.brush === 'fill').length, 3)
  assert.ok(insert.strokeBoxIou(fillBox('p', 0, 0, 1, 1), fillBox('q', 0, 0, 0.5, 1)) === 0.5)
  assert.equal(insert.strokeBoxIou(fillBox('p', 0, 0, 0.1, 0.1), fillBox('q', 0.5, 0.5, 0.6, 0.6)), 0)

  // Window: visible part only, 1 css px per cell, grows past 2.5 M cells.
  const sheet = { left: -100, top: -1000, width: 800, height: 3000 }
  const view = { left: 0, top: 0, width: 600, height: 900 }
  const w = insert.fillRasterWindow(sheet, view)
  assert.equal(w.cell, 1)
  assert.equal(w.cols, 600)
  assert.equal(w.rows, 900)
  assert.equal(w.originX, 100)
  assert.equal(w.originY, 1000)
  const big = insert.fillRasterWindow({ left: 0, top: 0, width: 4000, height: 3000 }, { left: 0, top: 0, width: 4000, height: 3000 })
  assert.ok(big.cell > 1 && big.cols * big.rows <= insert.FILL_MAX_CELLS)
  assert.equal(insert.fillRasterWindow({ left: 0, top: 0, width: 10, height: 10 }, { left: 50, top: 50, width: 10, height: 10 }), null)
  const cell = insert.sheetToFillCell(w, sheet.width, sheet.height, 0.5, 0.5)
  assert.deepEqual(cell, { x: 300, y: 500 })
  const back = insert.fillCellsToSheet(w, sheet.width, sheet.height, [cell])
  assert.ok(Math.abs(back[0].x - 0.5) < 1e-9 && Math.abs(back[0].y - 0.5) < 1e-9)

  // Fill paint: one closed even-odd path, normal opacity, no stroke, no marker coverage.
  const calls = []
  const ctx = new Proxy({}, {
    get: (_, key) => (key === 'canvas' ? { width: 100, height: 100 } : (...args) => { calls.push([String(key), ...args]) }),
    set: (_, key, value) => { calls.push([`set:${String(key)}`, value]); return true },
  })
  const fillStroke = { ...fillBox('f', 0.1, 0.1, 0.5, 0.5), color: '#10a33a', purpose: 'art', brush: 'fill', opacity: 0.5, baseWidth: 1, colorEffect: 'solid' }
  paint.drawInkStroke(ctx, fillStroke, 100, 100, 0.5)
  const names = calls.map((c) => c[0])
  assert.ok(names.includes('closePath'))
  assert.ok(calls.some((c) => c[0] === 'fill' && c[1] === 'evenodd'))
  assert.equal(names.includes('stroke'), false)
  assert.ok(calls.some((c) => c[0] === 'set:globalAlpha' && c[1] === 0.5))
  assert.equal(calls.filter((c) => c[0] === 'moveTo').length, 1)
  assert.equal(calls.filter((c) => c[0] === 'lineTo').length, 3)
  assert.equal(paint.inkStrokeIsTranslucent(fillStroke), false)
  assert.equal(paint.inkStrokeNeedsMarkerCoverage(fillStroke), false)
  assert.equal(paint.inkBrushPlan(fillStroke).markerLike, false)

  // Eraser: whole fill under the sample, only when no ink is touched there; never cut into pieces.
  const erase = await server.ssrLoadModule('/src/lib/toolErase.ts')
  const EW = 1000
  const EH = 1000
  const bigFill = { brush: 'fill', baseWidth: 1, purpose: 'art', points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.2 }, { x: 0.8, y: 0.8 }, { x: 0.2, y: 0.8 }, { x: 0.2, y: 0.2 }] }
  const edge = { brush: 'fineliner', baseWidth: 4, purpose: 'handwriting', points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.2 }] }
  const both = [bigFill, edge]
  for (const eraseFn of [erase.applyToolErase, erase.applyStrokeErase]) {
    const inside = eraseFn(both, [{ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.5 }], 10, EW, EH)
    assert.deepEqual(inside, [edge], 'fill goes whole, ink stays')
    const onInk = eraseFn(both, [{ x: 0.5, y: 0.2 }], 6, EW, EH)
    assert.ok(onInk.includes(bigFill), 'touching the outline ink keeps the fill')
    assert.equal(onInk.filter((s) => s.brush === 'fill').length, 1)
    assert.equal(eraseFn(both, [{ x: 0.95, y: 0.95 }], 6, EW, EH), both, 'a miss changes nothing')
  }

  // Midpoint.
  assert.deepEqual(mid.midpointOf({ x: 0.2, y: 0.4 }, { x: 0.4, y: 0.8 }), { x: 0.30000000000000004, y: 0.6000000000000001 })
  const SW = 1000
  const SH = 1000
  const line = { brush: 'fineliner', points: [{ x: 0.2, y: 0.2 }, { x: 0.5, y: 0.2 }] }
  const snapEnd = mid.snapMidpointTap({ x: 0.5 + 8 / SW, y: 0.2 + 3 / SH }, [line], [], SW, SH)
  assert.equal(snapEnd.snapped, true)
  assert.deepEqual([snapEnd.x, snapEnd.y], [0.5, 0.2])
  assert.equal(mid.snapMidpointTap({ x: 0.5 + 20 / SW, y: 0.2 }, [line], [], SW, SH).snapped, false)
  // Fills never snap.
  assert.equal(mid.snapMidpointTap({ x: 0.1, y: 0.1 }, [fillBox('f', 0.1, 0.1, 0.4, 0.4)], [], SW, SH).snapped, false)
  // A sharp corner snaps, a gentle bend does not.
  const corner = { points: [{ x: 0.1, y: 0.5 }, { x: 0.2, y: 0.5 }, { x: 0.3, y: 0.5 }, { x: 0.3, y: 0.6 }, { x: 0.3, y: 0.7 }] }
  const snapCorner = mid.snapMidpointTap({ x: 0.3 + 4 / SW, y: 0.5 - 4 / SH }, [corner], [], SW, SH)
  assert.equal(snapCorner.snapped, true)
  assert.deepEqual([snapCorner.x, snapCorner.y], [0.3, 0.5])
  const bend = { points: Array.from({ length: 60 }, (_, i) => ({ x: 0.1 + i * 0.004, y: 0.5 + Math.sin(i / 30) * 0.02 })) }
  const targets = mid.strokeSnapTargets(bend, SW, SH)
  assert.equal(targets.length, 2)
  // An earlier mark's centre snaps; the nearest candidate wins.
  const centreSnap = mid.snapMidpointTap({ x: 0.7 + 5 / SW, y: 0.7 }, [], [{ x: 0.7, y: 0.7 }], SW, SH)
  assert.deepEqual([centreSnap.x, centreSnap.y, centreSnap.snapped], [0.7, 0.7, true])
  // The x mark: two crossing segments with 5 px arms.
  const [s1, s2] = mid.midpointMarkSegments({ x: 0.5, y: 0.5 }, 500, 1000)
  assert.ok(Math.abs((s1[1].x - s1[0].x) * 500 - 10) < 1e-9)
  assert.ok(Math.abs((s2[1].y - s2[0].y) * 1000 + 10) < 1e-9)
  assert.equal(mid.midpointMarkWidth(1), 1.5)
  assert.equal(mid.midpointMarkWidth(8), 6)

  // Palette.
  assert.deepEqual([...palette.PEN_COLOR_CHOICES], ['#000000', '#1a56f0', '#8a2be2', '#e81123', '#ff8c00', '#10a33a'])
  assert.equal(palette.DEFAULT_PEN_COLOR, '#000000')
  assert.equal(palette.migratePenColor('#202333'), '#000000')
  assert.equal(palette.migratePenColor('#3D52D5'), '#1a56f0')
  assert.equal(palette.migratePenColor('#e2a21b'), '#ffb900')
  assert.equal(palette.migratePenColor('#123456'), '#123456')
  assert.deepEqual(palette.migrateRecentColors(['#7654d6', '#7a4dd6', '#123456']), ['#8a2be2', '#123456'])
  assert.equal(palette.ART_COLOR_CHOICES.length, 14)
  assert.equal(palette.QUICK_ART_COLOR_CHOICES[0], '#ffd000')

  // Laser trail lasts longer.
  assert.equal(laser.LASER_TRAIL_MS, 1200)
  let samples = []
  for (let i = 0; i < 400; i += 1) samples = laser.pushLaserSample(samples, { x: i * 5, y: 0, t: i })
  assert.equal(samples.length, 180)

  console.log('ink-fill-tools ok')
} finally {
  await server.close()
}
