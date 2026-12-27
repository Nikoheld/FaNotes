// Real Electron: the toolbar's Lasso gives a Word-like selection box.
//   The Lasso button circles ink and shows a box with eight round grips (regression: 2026.12.1-beta.4 opened an older
//   lasso with a dashed box, no grips and no dragging). A side grip dragged past the opposite side mirrors the ink
//   (without Shift too: then only the dragged axis flips and the ink stays upright),
//   dragging inside the box moves it, arrow keys nudge, each transform is one undo step, and the note on disk keeps
//   every stroke with its colour and pressure. The round handle above the box and the ±90° buttons turn the selection.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`lasso electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('lasso electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const line = (color, from, to, pressure = 0.5) => ({
  color,
  baseWidth: 8,
  pressureEnabled: false,
  brush: 'fineliner',
  purpose: 'handwriting',
  points: Array.from({ length: 24 }, (_, k) => ({
    x: from[0] + (to[0] - from[0]) * k / 23,
    y: from[1] + (to[1] - from[1]) * k / 23,
    t: k * 8,
    pressure,
  })),
})
// A magenta "L" on the left (mirroring puts its upright on the right) and a cyan bar that must never move.
const strokes = [
  line('#ff00ff', [0.12, 0.34], [0.12, 0.46], 0.3),
  line('#ff00ff', [0.12, 0.46], [0.34, 0.46], 0.7),
  line('#00ffff', [0.62, 0.4], [0.8, 0.4]),
]
const profile = createProfile('lasso-electron-')
const notePath = path.join(profile.vault, 'Spiegel.famd')
fs.writeFileSync(notePath, serializeFamd('# Spiegel\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Spiegel', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid',
  textFields: [],
}))
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  // `shift` holds Shift during the drag (CDP modifier 8): the free stretch of the selection grips.
  const drag = async (points, pointerType = 'pen', { hold, shift = false } = {}) => {
    const base = { button: 'left', pointerType, force: 0.5, modifiers: shift ? 8 : 0 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    if (hold) await hold()
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(350)
  }
  const steps = (from, to, count = 14) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const press = async (key) => { await page.keyboard.press(key); await sleep(250) }

  await page.locator('.file-tree__row', { hasText: 'Spiegel' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  // Magenta and cyan ink on the committed canvas: box, and how much magenta sits in the left and right fifth of its box.
  const ink = () => page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const { width, height } = canvas
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data
    const box = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, n: 0 })
    const magenta = box()
    const cyan = box()
    const columns = new Uint32Array(width)
    const rows = new Uint32Array(height)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4
        if (data[i + 3] < 200) continue
        const target = data[i] > 200 && data[i + 1] < 90 && data[i + 2] > 200 ? magenta : data[i] < 90 && data[i + 1] > 200 && data[i + 2] > 200 ? cyan : null
        if (!target) continue
        target.n += 1
        target.x0 = Math.min(target.x0, x); target.x1 = Math.max(target.x1, x)
        target.y0 = Math.min(target.y0, y); target.y1 = Math.max(target.y1, y)
        if (target === magenta) { columns[x] += 1; rows[y] += 1 }
      }
    }
    const fifth = Math.max(1, Math.round((magenta.x1 - magenta.x0) / 5))
    let left = 0
    let right = 0
    for (let x = magenta.x0; x < magenta.x0 + fifth; x += 1) left += columns[x]
    for (let x = magenta.x1 - fifth + 1; x <= magenta.x1; x += 1) right += columns[x]
    const tall = Math.max(1, Math.round((magenta.y1 - magenta.y0) / 5))
    let top = 0
    let bottom = 0
    for (let y = magenta.y0; y < magenta.y0 + tall; y += 1) top += rows[y]
    for (let y = magenta.y1 - tall + 1; y <= magenta.y1; y += 1) bottom += rows[y]
    return { magenta: { ...magenta, left, right, top, bottom }, cyan, scale: canvas.getBoundingClientRect().width / width }
  })
  const box = () => page.evaluate(() => {
    const element = document.querySelector('.lw-selection-rect.is-editable')
    if (!element) return null
    const r = element.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  })
  const center = (selector) => page.evaluate((target) => {
    const r = document.querySelector(target)?.getBoundingClientRect()
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
  }, selector)

  const start = await ink()
  check('fixture drawn', start.magenta.n > 100 && start.cyan.n > 50 && start.magenta.left > start.magenta.right * 2, JSON.stringify(start))

  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(300)
  check('the toolbar Lasso is pressed', await page.evaluate(() => document.querySelector('.lw-draw-toolbar button[aria-label="Lasso"]')?.getAttribute('aria-pressed') === 'true'))
  const canvasRect = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const on = (nx, ny) => ({ x: canvasRect.x + nx * canvasRect.w, y: canvasRect.y + ny * canvasRect.h })
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const shots = process.env.LASSO_SHOTS || profile.temporary
  await page.screenshot({ path: path.join(shots, 'lasso-box.png') })

  // Regression: the old overlay drew its own dashed box and had no grips.
  const grips = await page.evaluate(() => [...document.querySelectorAll('.lw-selection-rect.is-editable .lw-selection-scale')]
    .filter((grip) => getComputedStyle(grip).display !== 'none').map((grip) => grip.dataset.handle))
  check('no second lasso overlay', await page.evaluate(() => !document.querySelector('.lw-lasso-layer, .lw-lasso-selection')))
  check('the lasso box has eight round grips', JSON.stringify([...grips].sort()) === JSON.stringify(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']), JSON.stringify(grips))
  const selected = await box()
  check('the box frames the magenta ink only', Boolean(selected) && selected.x < start.magenta.x0 * start.scale + canvasRect.x && selected.x + selected.w < start.cyan.x0 * start.scale + canvasRect.x, JSON.stringify(selected))
  check('the box shows the move cursor', await page.evaluate(() => getComputedStyle(document.querySelector('.lw-selection-rect.is-editable')).cursor) === 'move')
  const gripRects = await page.evaluate(() => [...document.querySelectorAll('.lw-selection-rect.is-editable .lw-selection-scale')].map((grip) => grip.getBoundingClientRect().toJSON()))
  const actions = await page.evaluate(() => document.querySelector('.lw-selection-actions')?.getBoundingClientRect().toJSON())
  const overlaps = gripRects.filter((grip) => actions && grip.left < actions.right && actions.left < grip.right && grip.top < actions.bottom && actions.top < grip.bottom)
  check('the action bar does not cover a grip', Boolean(actions) && overlaps.length === 0, JSON.stringify({ actions, overlaps }))

  // Mirror with Shift (free stretch): the right side grip, dragged far past the left side, flips the x axis only.
  const east = await center('.lw-selection-scale.is-e')
  let flippedCursor = ''
  await drag(steps(east, { x: east.x - selected.w * 2, y: east.y + 30 }, 24), 'pen', {
    shift: true,
    hold: async () => { flippedCursor = await page.evaluate(() => document.querySelector('.lw-selection-rect.is-editable')?.style.cursor ?? '') },
  })
  const mirrored = await ink()
  await page.screenshot({ path: path.join(shots, 'lasso-mirrored.png') })
  check('the side grip resizes during the drag with its own cursor', flippedCursor === 'ew-resize', flippedCursor)
  check('past the opposite side the ink is mirrored', mirrored.magenta.right > mirrored.magenta.left * 2, JSON.stringify(mirrored.magenta))
  check('mirrored ink grows to the left of the old box', mirrored.magenta.x1 <= start.magenta.x0 + 16 && mirrored.magenta.x0 < start.magenta.x0 - 20, JSON.stringify({ start: start.magenta, mirrored: mirrored.magenta }))
  check('a side grip with Shift keeps the height', Math.abs((mirrored.magenta.y1 - mirrored.magenta.y0) - (start.magenta.y1 - start.magenta.y0)) <= 2, JSON.stringify(mirrored.magenta))
  check('other ink stays put', JSON.stringify(mirrored.cyan) === JSON.stringify(start.cyan))
  const afterMirror = await box()
  check('the box follows the mirrored ink', Boolean(afterMirror) && afterMirror.x < selected.x - 20, JSON.stringify(afterMirror))

  // Move: drag inside the box (mouse).
  const moveFrom = { x: afterMirror.x + afterMirror.w / 2, y: afterMirror.y + afterMirror.h / 2 }
  await drag(steps(moveFrom, { x: moveFrom.x + 120, y: moveFrom.y + 60 }), 'mouse')
  const moved = await ink()
  const dx = (moved.magenta.x0 - mirrored.magenta.x0) * moved.scale
  const dy = (moved.magenta.y0 - mirrored.magenta.y0) * moved.scale
  check('dragging inside the box moves the ink', Math.abs(dx - 120) < 12 && Math.abs(dy - 60) < 12, JSON.stringify({ dx, dy }))

  // Arrow keys nudge the selection.
  await press('Shift+ArrowLeft')
  const nudged = await ink()
  check('an arrow key nudges the selection', nudged.magenta.x0 < moved.magenta.x0, JSON.stringify({ moved: moved.magenta.x0, nudged: nudged.magenta.x0 }))

  // The note on disk: the same strokes, colours, widths and pressure; the magenta ink is mirrored.
  const saved = async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const payload = parseFamd(fs.readFileSync(notePath, 'utf8')).payload
      const list = payload?.ink?.strokes ?? []
      const upright = list.find((stroke) => stroke.color === '#ff00ff' && Math.abs(stroke.points[0].x - stroke.points.at(-1).x) < 0.01)
      const foot = list.find((stroke) => stroke.color === '#ff00ff' && stroke !== upright)
      if (upright && foot && upright.points[0].x > Math.max(...foot.points.map((point) => point.x)) - 0.005) return list
      await sleep(500)
    }
    return parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
  }
  const onDisk = await saved()
  if (process.env.LASSO_DEBUG) console.log('disk', JSON.stringify(onDisk.map((stroke) => [stroke.color, stroke.points[0].x.toFixed(3), stroke.points.at(-1).x.toFixed(3), stroke.points[0].y.toFixed(3)])), 'focus', await page.evaluate(() => document.activeElement?.className))
  const magentaOnDisk = onDisk.filter((stroke) => stroke.color === '#ff00ff')
  check('the saved note keeps every stroke', onDisk.length === 3 && magentaOnDisk.length === 2 && onDisk.some((stroke) => stroke.color === '#00ffff'), `${onDisk.length}`)
  check('colour, width and pressure survive the transform', magentaOnDisk.every((stroke) => stroke.baseWidth === 8 && stroke.points.length === 24)
    && magentaOnDisk.some((stroke) => stroke.points.every((point) => point.pressure === 0.3))
    && magentaOnDisk.some((stroke) => stroke.points.every((point) => point.pressure === 0.7)))
  const upright = magentaOnDisk.find((stroke) => Math.abs(stroke.points[0].x - stroke.points.at(-1).x) < 0.01)
  const foot = magentaOnDisk.find((stroke) => stroke !== upright)
  check('the saved upright is on the right of the foot (mirrored)', Boolean(upright && foot) && upright.points[0].x > Math.max(...foot.points.map((point) => point.x)) - 0.005)

  // One undo step per transform: nudge, move, mirror.
  await press('Control+z')
  const undoNudge = await ink()
  check('undo reverts the nudge', undoNudge.magenta.x0 === moved.magenta.x0 && undoNudge.magenta.y0 === moved.magenta.y0, JSON.stringify({ undoNudge: undoNudge.magenta, moved: moved.magenta }))
  await press('Control+z')
  const undoMove = await ink()
  check('undo reverts the move', undoMove.magenta.x0 === mirrored.magenta.x0 && undoMove.magenta.y0 === mirrored.magenta.y0, JSON.stringify(undoMove.magenta))
  await press('Control+z')
  const undoMirror = await ink()
  check('undo reverts the mirror', JSON.stringify(undoMirror.magenta) === JSON.stringify(start.magenta), JSON.stringify({ undoMirror: undoMirror.magenta, start: start.magenta }))

  // With Shift a corner moves freely: past the opposite side it mirrors that axis only. Lasso again first.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const before = await box()
  const se = await center('.lw-selection-scale.is-se')
  let cornerCursor = ''
  await drag(steps(se, { x: se.x - before.w * 1.6, y: se.y + 40 }, 24), 'pen', {
    shift: true,
    hold: async () => { cornerCursor = await page.evaluate(() => document.querySelector('.lw-selection-rect.is-editable')?.style.cursor ?? '') },
  })
  check('a corner mirrored on one axis swaps its resize cursor', cornerCursor === 'nesw-resize', cornerCursor)
  const cornerFlip = await ink()
  check('the corner grip mirrors left-right', cornerFlip.magenta.right > cornerFlip.magenta.left * 2, JSON.stringify(cornerFlip.magenta))
  await press('Control+z')
  check('undo reverts the corner mirror', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta))

  // Without Shift every grip scales evenly: the east grip grows both axes by one factor and the box stays
  // centred vertically; the left side stays put.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const evenBefore = await box()
  const evenEast = await center('.lw-selection-scale.is-e')
  await drag(steps(evenEast, { x: evenEast.x + evenBefore.w * 0.4, y: evenEast.y + 50 }, 20), 'pen')
  const even = await ink()
  const spanX = (ink) => ink.magenta.x1 - ink.magenta.x0
  const spanY = (ink) => ink.magenta.y1 - ink.magenta.y0
  const growX = spanX(even) / spanX(start)
  const growY = spanY(even) / spanY(start)
  const midY = (ink) => (ink.magenta.y0 + ink.magenta.y1) / 2
  check('an east grip drag scales both axes evenly', growX > 1.2 && Math.abs(growX - growY) < 0.08, JSON.stringify({ growX, growY }))
  check('the even side drag keeps the box centred on the other axis', Math.abs(midY(even) - midY(start)) <= 3, JSON.stringify({ even: even.magenta, start: start.magenta }))
  // The anchor is the padded box edge, so the ink's own left edge moves by the padding times (factor - 1) at most.
  check('the even side drag keeps the opposite side', Math.abs(even.magenta.x0 - start.magenta.x0) <= 0.1 * spanX(start) && even.magenta.x1 - start.magenta.x1 > 0.2 * spanX(start), JSON.stringify({ even: even.magenta, start: start.magenta }))
  check('the even drag leaves other ink alone', JSON.stringify(even.cyan) === JSON.stringify(start.cyan))
  await press('Control+z')
  check('undo reverts the even scale', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta))

  // Without Shift, an east grip dragged past the west side flips the ink left-right only (#1933): the "L" keeps its
  // foot at the bottom (a 180 degree turn would put it on top) and the size stays even on both axes.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const flipBox = await box()
  const flipEast = await center('.lw-selection-scale.is-e')
  await drag(steps(flipEast, { x: flipEast.x - flipBox.w * 2, y: flipEast.y }, 24), 'pen')
  const evenFlip = await ink()
  check('an even side drag past the opposite side mirrors left-right', evenFlip.magenta.right > evenFlip.magenta.left * 2, JSON.stringify(evenFlip.magenta))
  check('an even side flip keeps the ink upright (no 180 degree turn)', evenFlip.magenta.bottom > evenFlip.magenta.top * 2, JSON.stringify({ start: start.magenta, flipped: evenFlip.magenta }))
  check('an even side flip keeps the proportions', Math.abs(spanX(evenFlip) / spanX(start) - spanY(evenFlip) / spanY(start)) < 0.08, JSON.stringify({ x: spanX(evenFlip) / spanX(start), y: spanY(evenFlip) / spanY(start) }))
  await press('Control+z')
  check('undo reverts the even flip', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta))

  // The grip on the short axis of a wide selection takes its sensitivity from the long side (#1933): a 30 px drag
  // on the south grip scales by 30 / box width, not 30 / box height, and the edge moves less than the pointer.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const shortBox = await box()
  const south = await center('.lw-selection-scale.is-s')
  await drag(steps(south, { x: south.x, y: south.y + 30 }, 10), 'pen')
  const shortAxis = await ink()
  const shortGrow = spanX(shortAxis) / spanX(start)
  // The resize works on the ink itself: the box minus its 10 px padding on every side.
  const inkW = shortBox.w - 2 * 10 / 900 * canvasRect.w
  const inkH = shortBox.h - 2 * 10 / 1273 * canvasRect.h
  check('the short-axis grip is gentle on a wide box', shortBox.w > shortBox.h * 1.2 && shortGrow > 1.01 && Math.abs((shortGrow - 1) - 30 / inkW) < 0.04 && (shortGrow - 1) < 30 / inkH - 0.03, JSON.stringify({ shortGrow, box: shortBox, inkW, inkH }))
  await press('Control+z')
  check('undo reverts the short-axis scale', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta))

  // A second pointer must not hijack a live drag: a foreign pointerdown/move/up on the box mid-drag is ignored,
  // so the drag stays one move and one undo step.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const dragBox = await box()
  const grab = { x: dragBox.x + dragBox.w / 2, y: dragBox.y + dragBox.h / 2 }
  const foreign = (type, x, y) => page.evaluate(([kind, px, py]) => {
    const element = document.querySelector('.lw-selection-rect.is-editable')
    element?.dispatchEvent(new PointerEvent(kind, { pointerId: 77, pointerType: 'touch', isPrimary: false, bubbles: true, cancelable: true, clientX: px, clientY: py, buttons: kind === 'pointerup' ? 0 : 1 }))
  }, [type, x, y])
  await drag(steps(grab, { x: grab.x + 60, y: grab.y }, 12), 'pen', {
    hold: async () => {
      await foreign('pointerdown', grab.x, grab.y)
      await foreign('pointermove', grab.x + 300, grab.y + 200)
      await foreign('pointerup', grab.x + 300, grab.y + 200)
      await sleep(200)
    },
  })
  const dragged = await ink()
  const shiftPx = (dragged.magenta.x0 - start.magenta.x0) * dragged.scale
  check('a second pointer does not hijack the drag', Math.abs(shiftPx - 60) < 4 && Math.abs(dragged.magenta.y0 - start.magenta.y0) < 3, JSON.stringify({ shiftPx, dragged: dragged.magenta, start: start.magenta }))
  await press('Control+z')
  check('the hijack-proof drag is one undo step', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta))

  // Undo mid-drag ends the drag: the box goes, nothing half-moved stays and the release adds no step.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const dragBox2 = await box()
  const grab2 = { x: dragBox2.x + dragBox2.w / 2, y: dragBox2.y + dragBox2.h / 2 }
  await drag(steps(grab2, { x: grab2.x + 60, y: grab2.y }, 12), 'pen', { hold: async () => { await press('Control+z') } })
  await sleep(300)
  check('undo mid-drag leaves the ink where it started', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta), JSON.stringify((await ink()).magenta))
  check('undo mid-drag drops the selection box', (await box()) === null)

  // Rotate: the round handle above the box turns the selection about its middle (Shift snaps to 15 degrees) and shows
  // the angle; the action bar turns it by a quarter turn either way; Ctrl+R / Ctrl+Shift+R too. Each turn is one undo
  // step. Clockwise, the "L" lies on its upright (now on top) with its foot on the left.
  const near = (a, b, tolerance = 2) => ['x0', 'y0', 'x1', 'y1'].every((key) => Math.abs(a[key] - b[key]) <= tolerance)
  const quarterTurned = (ink) => Math.abs(spanX(ink) - spanY(start)) <= 4 && Math.abs(spanY(ink) - spanX(start)) <= 4
    && ink.magenta.top > ink.magenta.bottom * 2 && ink.magenta.left > ink.magenta.right * 2
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  check('the box has a rotate handle above it', await page.evaluate(() => {
    const handle = document.querySelector('.lw-selection-rect.is-editable .lw-selection-rotate')?.getBoundingClientRect()
    const frame = document.querySelector('.lw-selection-rect.is-editable')?.getBoundingClientRect()
    return Boolean(handle && frame && handle.bottom <= frame.top && Math.abs(handle.left + handle.width / 2 - (frame.left + frame.width / 2)) < 2)
  }))
  await page.locator('.lw-selection-actions button[data-rotate-step="90"]').click()
  await sleep(400)
  const cw = await ink()
  await page.screenshot({ path: path.join(shots, 'lasso-rotated.png') })
  check('the 90° button turns the selection clockwise, aspect-correct', quarterTurned(cw), JSON.stringify({ start: start.magenta, cw: cw.magenta }))
  check('the turn keeps the middle of the ink', Math.abs((cw.magenta.x0 + cw.magenta.x1) - (start.magenta.x0 + start.magenta.x1)) <= 4 && Math.abs(midY(cw) - midY(start)) <= 2)
  check('the turn leaves other ink alone', JSON.stringify(cw.cyan) === JSON.stringify(start.cyan))
  await page.locator('.lw-selection-actions button[data-rotate-step="-90"]').click()
  await sleep(400)
  const ccw = await ink()
  check('the -90° button turns it back', near(ccw.magenta, start.magenta), JSON.stringify({ ccw: ccw.magenta, start: start.magenta }))
  await press('Control+z')
  check('undo reverts the -90° turn (one step)', near((await ink()).magenta, cw.magenta, 0))
  await press('Control+z')
  check('undo reverts the 90° turn', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta))

  // Drag the handle a quarter circle clockwise with Shift: the angle snaps to 90 and shows while dragging.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  const handle = await center('.lw-selection-rotate')
  const frame = await box()
  const pivot = { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 }
  const radius = pivot.y - handle.y
  const arc = Array.from({ length: 19 }, (_, k) => {
    const angle = -Math.PI / 2 + (Math.PI / 2 + 0.03) * k / 18
    return { x: pivot.x + Math.cos(angle) * radius, y: pivot.y + Math.sin(angle) * radius }
  })
  let shown = ''
  let turningBox = ''
  await drag([handle, ...arc.slice(1)], 'mouse', {
    shift: true,
    hold: async () => {
      shown = await page.evaluate(() => document.querySelector('.lw-selection-angle')?.textContent ?? '')
      turningBox = await page.evaluate(() => document.querySelector('.lw-selection-rect.is-editable')?.style.transform ?? '')
    },
  })
  const dragged90 = await ink()
  check('dragging the handle shows the angle', shown === '90°', shown)
  check('the box turns with the ink while dragging', /rotate\(90deg\)/.test(turningBox), turningBox)
  check('dragging the handle with Shift turns by 90 degrees', quarterTurned(dragged90) && near(dragged90.magenta, cw.magenta, 3), JSON.stringify({ dragged90: dragged90.magenta, cw: cw.magenta }))
  check('the box fits the turned ink after the drag', await page.evaluate(() => {
    const element = document.querySelector('.lw-selection-rect.is-editable')
    return Boolean(element) && !element.style.transform && !('turning' in element.dataset)
  }))
  const savedTurn = async () => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const list = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
      const magenta = list.filter((stroke) => stroke.color === '#ff00ff')
      // The upright (pressure 0.3) lies flat after a quarter turn.
      const upright = magenta.find((stroke) => stroke.points.every((point) => point.pressure === 0.3))
      if (upright && Math.abs(upright.points[0].y - upright.points.at(-1).y) < 0.005) return list
      await sleep(500)
    }
    return null
  }
  const turnedOnDisk = await savedTurn()
  check('the saved note keeps every stroke, width and pressure after a turn', Boolean(turnedOnDisk) && turnedOnDisk.length === 3
    && turnedOnDisk.filter((stroke) => stroke.color === '#ff00ff').every((stroke) => stroke.baseWidth === 8 && stroke.points.length === 24))
  await press('Control+z')
  check('the handle drag is one undo step', JSON.stringify((await ink()).magenta) === JSON.stringify(start.magenta), JSON.stringify((await ink()).magenta))

  // Keyboard: Ctrl+R clockwise, Ctrl+Shift+R back.
  await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
  await sleep(300)
  await press('Control+r')
  check('Ctrl+R turns the selection 90 degrees clockwise', near((await ink()).magenta, cw.magenta, 0), JSON.stringify((await ink()).magenta))
  await press('Control+Shift+R')
  check('Ctrl+Shift+R turns it back', near((await ink()).magenta, start.magenta))
  check('the window did not reload', Boolean(await box()))
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`lasso electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
