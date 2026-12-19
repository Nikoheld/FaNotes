// Real Electron: turning and scaling a lasso selection with the pen.
//   Rotate handle: whole degrees always; with the 6 degree "Einrasten beim Drehen" zone, detents every 15 degrees that
//   the pen stays in through a tremble; Alt = free; angles count from the original orientation, so going back to 0 gives the exact first
//   ink; passing 180 keeps counting; a farther pen turns finer; arrow keys turn 1 degree; the angle can be typed.
//   Grips: the opposite corner of the ink stays exactly put, the box does not jump on release, an even scale takes the pen
//   width along, a stretch keeps it, tiny selections keep eight separate grips, one undo step per gesture, also on a
//   turned sheet.
// LASSO_PROBE=1 prints what happens instead of asserting (to compare main with a change).
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, showSheetMiddle, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`lasso turn scale electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('lasso turn scale electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const probe = process.env.LASSO_PROBE === '1'
const check = (name, pass, detail = '') => { if (probe) console.log(`${pass ? 'ok  ' : 'BAD '} ${name} ${detail}`); else reporter.ok(name, pass, detail) }

const at = '2026-11-01T00:00:00.000Z'
const line = (color, from, to, pressure = 0.5, width = 8) => ({
  color, baseWidth: width, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 24 }, (_, k) => ({ x: from[0] + (to[0] - from[0]) * k / 23, y: from[1] + (to[1] - from[1]) * k / 23, t: k * 8, pressure })),
})
// A magenta "L" (the selection), a cyan bar that must never move, and a short green dash far away (a tiny selection).
const strokes = [line('#ff00ff', [0.12, 0.34], [0.12, 0.46], 0.3), line('#ff00ff', [0.12, 0.46], [0.34, 0.46], 0.7), line('#00ffff', [0.62, 0.4], [0.8, 0.4]), line('#00aa00', [0.55, 0.7], [0.5575, 0.7], 0.5, 3)]
// The widest "Einrasten beim Drehen" zone (6 degrees): the tremble and return-to-0 cases below need a sticky detent.
// The default 1 degree zone has its own check (check-turn-snap-electron.mjs).
const profile = createProfile('lasso-turn-scale-', { theme: process.env.LASSO_THEME || 'light', turnSnapDegrees: 6 })
const notePath = path.join(profile.vault, 'Drehen.famd')
fs.writeFileSync(notePath, serializeFamd('# Drehen\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Drehen', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'grid', textFields: [],
}))
const shots = process.env.LASSO_SHOTS || profile.temporary
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const send = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', pointerType: 'pen', force: 0.5, ...extra })
  /** A pen drag; `hold(point, index)` runs after each move (to read the screen while the pen is down). */
  const drag = async (points, { modifiers = 0, hold, release = true } = {}) => {
    await send('mouseMoved', points[0], { modifiers })
    await send('mousePressed', points[0], { buttons: 1, clickCount: 1, modifiers })
    for (const [index, point] of points.slice(1).entries()) { await send('mouseMoved', point, { buttons: 1, modifiers }); await sleep(16); if (hold) await hold(point, index) }
    if (release) { await send('mouseReleased', points.at(-1), { buttons: 0, clickCount: 1, modifiers }); await sleep(450) }
  }
  const steps = (from, to, count = 14) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const press = async (key) => { await page.keyboard.press(key); await sleep(300) }
  const rect = (selector) => page.evaluate((target) => { const r = document.querySelector(target)?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null }, selector)
  const centre = async (selector) => { const r = await rect(selector); return r && { x: r.x + r.w / 2, y: r.y + r.h / 2 } }
  const box = () => rect('.lw-selection-rect.is-editable')
  const readout = () => page.evaluate(() => document.querySelector('.lw-selection-angle')?.textContent ?? '')

  await page.locator('.file-tree__row', { hasText: 'Drehen' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  await showSheetMiddle(page)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const sheetPx = await page.evaluate(() => { const o = document.querySelector('.lw-page-overlay'); return { w: o.clientWidth, h: o.clientHeight } })
  const magentaOf = (list) => list.filter((stroke) => stroke.color === '#ff00ff')
  const strokesOnDisk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
  /** The saved note once it stops changing for a moment (the autosave is debounced). */
  const settled = async (until = null) => {
    let last = ''
    for (let n = 0; n < 50; n += 1) {
      const list = strokesOnDisk()
      const text = JSON.stringify(list)
      if (until ? until(list) && text === last : text === last && n > 2) return list
      last = text
      await sleep(400)
    }
    return strokesOnDisk()
  }
  const pageBox = (list) => {
    const points = list.flatMap((stroke) => stroke.points)
    return { x0: Math.min(...points.map((p) => p.x)), x1: Math.max(...points.map((p) => p.x)), y0: Math.min(...points.map((p) => p.y)), y1: Math.max(...points.map((p) => p.y)) }
  }
  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(300)
  const canvasRect = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const on = (nx, ny) => ({ x: canvasRect.x + nx * canvasRect.w, y: canvasRect.y + ny * canvasRect.h })
  const lassoL = async () => {
    await drag([on(0.07, 0.31), on(0.42, 0.31), on(0.42, 0.5), on(0.07, 0.5), on(0.07, 0.31)])
    await sleep(300)
  }
  await lassoL()
  // The app maps the stored x of a synthetic note onto its page width on the first save; compare with what it saved.
  await press('ArrowRight')
  await press('Control+z')
  /** LASSO_TRACE=1: what the file and the canvas show right now (width of the magenta ink in px). */
  const trace = async (label) => {
    if (process.env.LASSO_TRACE !== '1') return
    const live = await page.evaluate(() => {
      const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
      const { width, height } = canvas
      const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data
      let x0 = Infinity; let x1 = -Infinity
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const i = (y * width + x) * 4; if (data[i + 3] > 200 && data[i] > 200 && data[i + 1] < 90 && data[i + 2] > 200) { x0 = Math.min(x0, x); x1 = Math.max(x1, x) } }
      return x1 - x0
    })
    const file = strokesOnDisk().filter((stroke) => stroke.color === '#ff00ff').flatMap((stroke) => stroke.points)
    const all = strokesOnDisk()
    console.log(`TRACE ${label}: live ${live}px, file ${((Math.max(...file.map((p) => p.x)) - Math.min(...file.map((p) => p.x))) * sheetPx.w).toFixed(1)}, strokes ${all.length}, first ${JSON.stringify(file[0])}, mtime ${fs.statSync(notePath).mtimeMs % 1000000}`)
  }
  const original = JSON.parse(JSON.stringify(await settled((list) => Math.abs(magentaOf(list)[0].points[0].x - 0.12) > 1e-6)))
  await lassoL()
  const originalBox = pageBox(magentaOf(original))
  /** The width (page widths) of the magenta ink after turning it by `degrees` about the middle of its box (page aspect 1273/900). */
  const turnedWidth = (degrees) => {
    const aspect = sheetPx.h / sheetPx.w
    const cx = (originalBox.x0 + originalBox.x1) / 2
    const cy = (originalBox.y0 + originalBox.y1) / 2
    const turned = magentaOf(original).flatMap((stroke) => stroke.points).map((p) => {
      const px = p.x - cx; const py = (p.y - cy) * aspect
      return px * Math.cos(degrees * Math.PI / 180) - py * Math.sin(degrees * Math.PI / 180)
    })
    return (Math.max(...turned) - Math.min(...turned)) * sheetPx.w
  }
  const undoBack = async () => { await press('Control+z'); await settled(samePoints) }
  const samePoints = (list) => magentaOf(list).every((stroke, i) => stroke.points.every((p, k) => Math.abs(p.x - magentaOf(original)[i].points[k].x) < 1e-9 && Math.abs(p.y - magentaOf(original)[i].points[k].y) < 1e-9))

  // ------------------------------------------------------------------ the rotate handle
  const handle0 = await centre('.lw-selection-rotate')
  const hit0 = await rect('.lw-selection-rotate')
  const frame0 = await box()
  check('the rotate handle has a pen-sized hit area', Boolean(hit0) && hit0.w >= 28 && hit0.h >= 28, JSON.stringify(hit0))
  check('the rotate handle sits above the box, centred', Boolean(handle0 && frame0) && handle0.y < frame0.y && Math.abs(handle0.x - (frame0.x + frame0.w / 2)) < 2, JSON.stringify({ handle0, frame0 }))
  const pivot = { x: frame0.x + frame0.w / 2, y: frame0.y + frame0.h / 2 }
  const radius = pivot.y - handle0.y
  /** The pen at `degrees` clockwise from straight up, `distance` px from the pivot. */
  const penAt = (degrees, distance = radius) => ({ x: pivot.x + Math.sin(degrees * Math.PI / 180) * distance, y: pivot.y - Math.cos(degrees * Math.PI / 180) * distance })
  /** A pen path from the handle round to `to` degrees, in small steps (the unwrapped angle follows it). */
  const arcTo = (from, to, distance = radius, count = 0) => {
    const n = count || Math.max(4, Math.ceil(Math.abs(to - from) / 4))
    return Array.from({ length: n + 1 }, (_, k) => penAt(from + (to - from) * k / n, distance))
  }
  await page.screenshot({ path: path.join(shots, 'turn-handle.png') })

  // A tremble around 47 degrees: the readout reads 45 and stays through 49 and 41 (the pen stays in the detent).
  const reads = []
  const trail = [...arcTo(0, 47), ...[49, 44, 50, 42, 47].map((degrees) => penAt(degrees))]
  await drag([handle0, ...trail], { hold: async (point, index) => { reads.push(await readout()) }, release: false })
  const inDetent = reads.slice(-5)
  check('near 45 degrees the readout shows 45 and holds through a tremble', inDetent.every((text) => text === '45°'), JSON.stringify(reads.slice(-8)))
  check('the box turns with the pen while dragging', /rotate\(45deg\)/.test(await page.evaluate(() => document.querySelector('.lw-selection-rect.is-editable')?.style.transform ?? '')))
  await page.screenshot({ path: path.join(shots, 'turn-detent-45.png') })
  // Further away from 45 the pen leaves the detent and then reads whole degrees.
  await send('mouseMoved', penAt(53), { buttons: 1 })
  await sleep(60)
  const leftDetent = await readout()
  check('beyond the hold zone the pen leaves the detent and reads whole degrees', /^\d+°$/.test(leftDetent) && leftDetent !== '45°', leftDetent)
  await send('mouseMoved', penAt(47), { buttons: 1, modifiers: 1 })
  await sleep(60)
  const alt = await readout()
  check('Alt turns free (no detent) in whole degrees', alt === '47°', alt)
  await send('mouseMoved', penAt(90.4), { buttons: 1 })
  await sleep(60)
  check('90 degrees is caught', await readout() === '90°', await readout())
  await send('mouseReleased', penAt(90.4), { buttons: 0, clickCount: 1 })
  await sleep(500)
  const after90 = await settled((list) => !samePoints(list))
  const box90 = pageBox(magentaOf(after90))
  check('the turned ink is saved as a quarter turn', Math.abs((box90.x1 - box90.x0) * sheetPx.w - (originalBox.y1 - originalBox.y0) * sheetPx.h) < 1.5 && Math.abs((box90.y1 - box90.y0) * sheetPx.h - (originalBox.x1 - originalBox.x0) * sheetPx.w) < 1.5, JSON.stringify({ box90, originalBox }))
  check('a pen turn keeps the pen width and the other ink', magentaOf(after90).every((stroke) => stroke.baseWidth === 8) && after90.filter((stroke) => stroke.color !== '#ff00ff').every((stroke, k) => JSON.stringify(stroke) === JSON.stringify(original.filter((o) => o.color !== '#ff00ff')[k])))

  // Counting from the original orientation: a second drag starts at 90 and back at 0 the first ink is back exactly.
  const handle1 = await centre('.lw-selection-rotate')
  const frame1 = await box()
  pivot.x = frame1.x + frame1.w / 2; pivot.y = frame1.y + frame1.h / 2
  const radius1 = Math.hypot(handle1.x - pivot.x, handle1.y - pivot.y)
  const startAngle = Math.atan2(handle1.x - pivot.x, pivot.y - handle1.y) * 180 / Math.PI
  const readsBack = []
  const rawBack = (degrees) => penAt(startAngle + degrees, radius1)
  await drag([handle1, ...Array.from({ length: 20 }, (_, k) => rawBack(-90 * (k + 1) / 20 - (k === 19 ? 1.2 : 0)))], { hold: async () => { readsBack.push(await readout()) } })
  check('the readout counts from the original orientation (back at 0)', readsBack.at(-1) === '0°', JSON.stringify(readsBack.slice(-4)))
  const back = await settled(samePoints)
  const exact = JSON.stringify(magentaOf(back).map((stroke) => stroke.points.map((p) => [p.x, p.y]))) === JSON.stringify(magentaOf(original).map((stroke) => stroke.points.map((p) => [p.x, p.y])))
  check('turning back to 0 gives the first ink back exactly (the very same points)', exact)
  await press('Control+z')
  await press('Control+z')
  check('two turns are two undo steps', samePoints(await settled(samePoints)))

  // Past 180 degrees the angle keeps counting (the readout wraps to -180..180).
  await lassoL()
  const handle2 = await centre('.lw-selection-rotate')
  const reads2 = []
  // 202: 7 degrees off the nearest detent, so it is free even with the 6 degree zone.
  await drag([handle2, ...arcTo(0, 202, radius)], { hold: async () => { reads2.push(await readout()) } })
  check('a turn past 180 degrees keeps counting', reads2.at(-1) === '-158°', JSON.stringify(reads2.slice(-6)))
  await undoBack()

  // Farther from the handle turns finer: the same sideways pen movement (20 px) turns three times less at three times the distance.
  const sideways = async (path) => {
    await lassoL()
    const start = await centre('.lw-selection-rotate')
    await drag([start, ...path(start)], { modifiers: 1, release: false })
    const text = await readout()
    await send('mouseReleased', start, { buttons: 0, clickCount: 1 }); await sleep(400)
    await undoBack()
    return Number.parseFloat(text)
  }
  const nearDegrees = await sideways((start) => [{ x: start.x + 20, y: start.y }])
  const farDegrees = await sideways((start) => [{ x: pivot.x, y: pivot.y - radius * 3 }, { x: pivot.x + 20, y: pivot.y - radius * 3 }])
  check('a farther pen turns finer (20 px sideways at 3x the distance turns about a third)', nearDegrees > 0 && farDegrees > 0 && nearDegrees / farDegrees > 2.2, `${nearDegrees}° near, ${farDegrees}° far`)

  await trace('before keyboard')
  // Keyboard on the handle: arrows turn 1 degree, Shift 15, Home gives 0 back; double click types an angle.
  await lassoL()
  await page.locator('.lw-selection-rotate').focus()
  for (let n = 0; n < 8; n += 1) await page.keyboard.press('ArrowRight')
  await sleep(500)
  await trace('after arrows')
  const keyed = pageBox(magentaOf(await settled((list) => !samePoints(list))))
  const widthKeyed = (keyed.x1 - keyed.x0) * sheetPx.w
  check('arrow keys on the handle turn by 1 degree each', Math.abs(widthKeyed - turnedWidth(8)) < 0.05 && Math.abs(turnedWidth(8) - turnedWidth(0)) > 0.3, `${widthKeyed.toFixed(2)} vs ${turnedWidth(8).toFixed(2)}`)
  await undoBack()
  check('a burst of arrow presses is one undo step', samePoints(await settled(samePoints)))
  await lassoL()
  await page.locator('.lw-selection-rotate').dblclick()
  await sleep(300)
  check('a double click on the handle opens the angle field', await page.evaluate(() => Boolean(document.querySelector('.lw-selection-angle-input'))))
  // An empty field changes nothing; Escape cancels; leaving the field applies a decimal such as 22.5.
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
  await page.keyboard.press('Enter')
  await sleep(1500)
  check('an empty angle field leaves the selection as it was', samePoints(strokesOnDisk()) && !(await page.evaluate(() => Boolean(document.querySelector('.lw-selection-angle-input')))))
  await page.locator('.lw-selection-rotate').dblclick()
  await sleep(300)
  await page.keyboard.type('70')
  await page.keyboard.press('Escape')
  await sleep(1500)
  check('Escape cancels the typed angle', samePoints(strokesOnDisk()))
  await page.locator('.lw-selection-rotate').dblclick()
  await sleep(300)
  await page.keyboard.type('22.5')
  await page.keyboard.press('Tab')
  await sleep(600)
  const decimal = pageBox(magentaOf(await settled((list) => !samePoints(list))))
  check('leaving the field applies the angle with its decimal (22.5)', Math.abs((decimal.x1 - decimal.x0) * sheetPx.w - turnedWidth(22.5)) < 0.05 && Math.abs(turnedWidth(22.5) - turnedWidth(23)) > 0.01, `${((decimal.x1 - decimal.x0) * sheetPx.w).toFixed(2)} vs ${turnedWidth(22.5).toFixed(2)}`)
  await undoBack()
  await lassoL()
  await page.locator('.lw-selection-rotate').dblclick()
  await sleep(300)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('30')
  await page.keyboard.press('Enter')
  await sleep(600)
  const typed = pageBox(magentaOf(await settled((list) => !samePoints(list))))
  check('a typed angle turns the selection to exactly that angle', Math.abs((typed.x1 - typed.x0) * sheetPx.w - turnedWidth(30)) < 0.05, `${((typed.x1 - typed.x0) * sheetPx.w).toFixed(2)} vs ${turnedWidth(30).toFixed(2)}`)
  await undoBack()

  // ------------------------------------------------------------------ the grips
  await lassoL()
  const before = original
  const beforeBox = originalBox
  const gripRects = await page.evaluate(() => [...document.querySelectorAll('.lw-selection-rect.is-editable .lw-selection-scale')].map((grip) => { const r = grip.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }))
  const apart = gripRects.every((a, i) => gripRects.every((b, j) => i === j || a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5))
  check('the eight grips of the box do not overlap', apart)
  const se = await centre('.lw-selection-scale.is-se')
  const frameBefore = await box()
  let during = null
  await drag(steps(se, { x: se.x + 150, y: se.y + 90 }, 20), { hold: async (point, index) => { if (index === 19) during = { box: await box(), size: await readout() } }, release: false })
  const duringRect = await box()
  await send('mouseReleased', { x: se.x + 150, y: se.y + 90 }, { buttons: 0, clickCount: 1 })
  await sleep(500)
  const afterRect = await box()
  await page.screenshot({ path: path.join(shots, 'scale-after.png') })
  check('no jump on release: the box is where it was before the pen came up', Boolean(duringRect && afterRect) && Math.abs(duringRect.x - afterRect.x) < 1.5 && Math.abs(duringRect.y - afterRect.y) < 1.5 && Math.abs(duringRect.w - afterRect.w) < 1.5 && Math.abs(duringRect.h - afterRect.h) < 1.5, JSON.stringify({ duringRect, afterRect }))
  const grown = await settled((list) => !samePoints(list))
  const grownBox = pageBox(magentaOf(grown))
  const factorX = (grownBox.x1 - grownBox.x0) / (beforeBox.x1 - beforeBox.x0)
  const factorY = (grownBox.y1 - grownBox.y0) / (beforeBox.y1 - beforeBox.y0)
  check('the corner drag scales evenly', factorX > 1.2 && Math.abs(factorX - factorY) < 0.01, `${factorX.toFixed(3)} ${factorY.toFixed(3)}`)
  check('the opposite corner of the ink stays exactly put', Math.abs(grownBox.x0 - beforeBox.x0) < 1e-6 && Math.abs(grownBox.y0 - beforeBox.y0) < 1e-6, JSON.stringify({ drift: [grownBox.x0 - beforeBox.x0, grownBox.y0 - beforeBox.y0] }))
  const widths = magentaOf(grown).map((stroke) => stroke.baseWidth)
  check('an even scale takes the pen width along', widths.every((w) => Math.abs(w / 8 - factorX) < 0.02), `${widths} for ${factorX.toFixed(3)}`)
  check('a scale leaves the other ink alone', JSON.stringify(grown.filter((stroke) => stroke.color === '#00ffff')) === JSON.stringify(original.filter((stroke) => stroke.color === '#00ffff')))
  check('the size readout showed the factor while dragging', during && /^\d+ %$/.test(during.size), JSON.stringify(during?.size))
  await undoBack()
  check('a scale is one undo step', samePoints(await settled(samePoints)))

  // Shift stretch keeps the pen width.
  await lassoL()
  const east = await centre('.lw-selection-scale.is-e')
  await drag(steps(east, { x: east.x + 200, y: east.y }, 20), { modifiers: 8 })
  const stretched = await settled((list) => !samePoints(list))
  const stretchedBox = pageBox(magentaOf(stretched))
  check('a one-axis stretch keeps the pen width', magentaOf(stretched).every((stroke) => stroke.baseWidth === 8) && (stretchedBox.x1 - stretchedBox.x0) > (beforeBox.x1 - beforeBox.x0) * 1.5 && Math.abs((stretchedBox.y1 - stretchedBox.y0) - (beforeBox.y1 - beforeBox.y0)) < 1e-6)
  await press('Control+z')
  await settled(samePoints)

  // A tiny selection (a 7 px dash): the eight grips still sit apart and the drag scales it.
  const dash = original.find((stroke) => stroke.color === '#00aa00').points[0]
  await drag([on(dash.x - 0.05, 0.67), on(dash.x + 0.06, 0.67), on(dash.x + 0.06, 0.73), on(dash.x - 0.05, 0.73), on(dash.x - 0.05, 0.67)])
  await sleep(300)
  const tinyGrips = await page.evaluate(() => [...document.querySelectorAll('.lw-selection-rect.is-editable .lw-selection-scale')].map((grip) => { const r = grip.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }))
  const tinyApart = tinyGrips.length === 8 && tinyGrips.every((a, i) => tinyGrips.every((b, j) => i === j || a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5))
  check('a tiny selection keeps eight separate grips', tinyApart, JSON.stringify(tinyGrips.map((g) => [Math.round(g.x), Math.round(g.y)])))
  const tinyEast = await centre('.lw-selection-scale.is-se')
  await drag(steps(tinyEast, { x: tinyEast.x + 60, y: tinyEast.y + 60 }, 12))
  const tiny = (await settled((list) => Math.abs(list.find((stroke) => stroke.color === '#00aa00').points.at(-1).x - dash.x) > 0.0099)).find((stroke) => stroke.color === '#00aa00')
  check('a tiny selection can be scaled up (a dash of 7 px becomes longer)', Math.abs(tiny.points.at(-1).x - tiny.points[0].x) > Math.abs(original.find((stroke) => stroke.color === '#00aa00').points.at(-1).x - dash.x) * 2, String(tiny.points.at(-1).x - tiny.points[0].x))
  await press('Control+z')
  await sleep(300)

  // On a turned sheet the corner still stays put (page coordinates). Alt+wheel turns the sheet by 15 degrees a notch.
  await settled(samePoints)
  const wheelAt = await page.evaluate(() => { const b = document.querySelector('.paper-view').getBoundingClientRect(); return { x: b.left + b.width * 0.7, y: b.top + b.height * 0.7 } })
  for (let n = 0; n < 2; n += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelAt.x, y: wheelAt.y, deltaX: 0, deltaY: -100, modifiers: 1 }); await sleep(250) }
  await sleep(900)
  // The sheet turned counter-clockwise keeps the L in view; the lasso stays the tool.
  const lassoButton = page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first()
  if (!(await lassoButton.evaluate((node) => node.classList.contains('is-active') || node.getAttribute('aria-pressed') === 'true'))) await lassoButton.click()
  await sleep(300)
  const turnedPoints = await page.evaluate(() => {
    const plane = document.querySelector('.paper-sheet-plane') || document.querySelector('.paper-view .unified-paper')
    return { transform: plane?.style.transform ?? '' }
  })
  check('the sheet is turned for the last part', /rotate\(-/.test(turnedPoints.transform), JSON.stringify(turnedPoints))
  // Map page fractions to the screen with a probe inside the (turned) page overlay.
  const place = async (nx, ny) => page.evaluate(([fx, fy]) => {
    const overlay = document.querySelector('.lw-page-overlay')
    const probe = document.createElement('i')
    probe.style.cssText = `position:absolute;left:${fx * 100}%;top:${fy * 100}%;width:0;height:0;pointer-events:none`
    overlay.appendChild(probe)
    const r = probe.getBoundingClientRect()
    probe.remove()
    return { x: r.left, y: r.top }
  }, [nx, ny])
  await drag([await place(0.07, 0.31), await place(0.42, 0.31), await place(0.42, 0.5), await place(0.07, 0.5), await place(0.07, 0.31)])
  await sleep(400)
  await page.screenshot({ path: path.join(shots, 'turned-sheet-selection.png') })
  const turnedBefore = originalBox
  const seTurned = await centre('.lw-selection-scale.is-se')
  if (seTurned) {
    await drag(steps(seTurned, { x: seTurned.x + 60, y: seTurned.y + 120 }, 20))
    const turnedAfter = pageBox(magentaOf(await settled((list) => !samePoints(list))))
    const fx = (turnedAfter.x1 - turnedAfter.x0) / (turnedBefore.x1 - turnedBefore.x0)
    const fy = (turnedAfter.y1 - turnedAfter.y0) / (turnedBefore.y1 - turnedBefore.y0)
    check('on a turned sheet the scale is even and the far corner stays put', Math.abs(fx - fy) < 0.01 && Math.abs(turnedAfter.x0 - turnedBefore.x0) < 1e-6 && Math.abs(turnedAfter.y0 - turnedBefore.y0) < 1e-6 && Math.abs(fx - 1) > 0.05, JSON.stringify({ fx, fy, drift: [turnedAfter.x0 - turnedBefore.x0, turnedAfter.y0 - turnedBefore.y0] }))
  } else check('the selection is there on a turned sheet', false)
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (!probe) console.log(`lasso turn scale electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(!probe && reporter.failed() ? 1 : 0)
