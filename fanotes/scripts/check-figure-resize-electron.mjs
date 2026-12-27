// Real Electron: a figure from the figure library can be resized with the lasso grips (owner report 2026-12-10:
// "I can't scale or resize figures from the figure library").
//   - A tap with the library open places a figure (one point drawn at a size). The lasso box around it frames the
//     figure's drawing, not a few pixels around its centre point.
//   - Dragging the box's bottom-right corner grip outwards makes the drawn figure bigger; the saved note has the
//     bigger size (`baseWidth`) and a thicker line (`figureLineWidth`), the same fields the Android app reads.
//   - One undo brings the figure back to its old size. Other ink stays put.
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
if (skipReason) { console.log(`figure resize electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('figure resize electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
// A cyan bar at the bottom that must never move.
const bar = {
  color: '#00ffff', baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.55 + 0.3 * k / 19, y: 0.9, t: k * 8, pressure: 0.5 })),
}
const profile = createProfile('figure-resize-electron-')
const notePath = path.join(profile.vault, 'Figur.famd')
fs.writeFileSync(notePath, serializeFamd('# Figur\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Figur', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [bar] },
  paperStyle: 'plain',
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
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const steps = (from, to, count = 16) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const press = async (key) => { await page.keyboard.press(key); await sleep(300) }
  const readStrokes = async (accept, timeout = 12_000) => {
    const end = Date.now() + timeout
    let list = []
    while (Date.now() < end) {
      list = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
      if (accept(list)) return list
      await sleep(400)
    }
    return list
  }

  await page.locator('.file-tree__row', { hasText: 'Figur' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const openTool = async (label) => {
    const direct = page.locator(`.lw-draw-toolbar button[aria-label="${label}"]`).first()
    if (await direct.count()) { await direct.click(); await sleep(400); return }
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: label, exact: true }).first().click()
    await sleep(400)
  }
  // Ink on the committed canvas in client px: the figure (any opaque ink that is not the cyan bar) and the bar.
  const ink = () => page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const { width, height } = canvas
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data
    const box = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, n: 0 })
    const figure = box()
    const cyan = box()
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4
        if (data[i + 3] < 160) continue
        const target = data[i] < 90 && data[i + 1] > 200 && data[i + 2] > 200 ? cyan : figure
        target.n += 1
        target.x0 = Math.min(target.x0, x); target.x1 = Math.max(target.x1, x)
        target.y0 = Math.min(target.y0, y); target.y1 = Math.max(target.y1, y)
      }
    }
    const rect = canvas.getBoundingClientRect()
    const scale = rect.width / width
    const client = (b) => ({ x: rect.left + b.x0 * scale, y: rect.top + b.y0 * scale, w: (b.x1 - b.x0) * scale, h: (b.y1 - b.y0) * scale, n: b.n })
    return { figure: client(figure), cyan: client(cyan) }
  })
  const selectionBox = () => page.evaluate(() => {
    const element = document.querySelector('.lw-selection-rect.is-editable')
    if (!element) return null
    const r = element.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  })
  const center = (selector) => page.evaluate((target) => {
    const r = document.querySelector(target)?.getBoundingClientRect()
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
  }, selector)

  // ---- Place a figure -----------------------------------------------------------------------------
  await openTool('Figuren')
  await page.waitForSelector('.lw-figure-library', { timeout: 10_000 })
  // A page point the library panel does not cover.
  const spot = await page.evaluate(() => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-live').getBoundingClientRect()
    for (let y = canvas.top + 220; y < Math.min(canvas.bottom, innerHeight) - 160; y += 40) {
      for (let x = canvas.left + 160; x < Math.min(canvas.right, innerWidth) - 200; x += 40) {
        const hit = document.elementFromPoint(x, y)
        if (hit && hit.closest('.lw-canvas-surface, .lw-tablet-canvas') && !hit.closest('.lw-figure-library, .lw-graph-panel, .lw-art-studio, .lw-draw-toolbar')) return { x, y }
      }
    }
    return null
  })
  if (!spot) throw new Error('no page point reachable')
  await drag([spot, spot])
  let strokes = await readStrokes((list) => list.length >= 2)
  const placed = strokes.find((stroke) => typeof stroke.figureId === 'string')
  check('a tap places a figure', Boolean(placed) && placed.points.length === 1 && placed.baseWidth >= 40, JSON.stringify(placed && [placed.figureId, placed.baseWidth, placed.figureLineWidth]))
  await openTool('Figuren')
  await sleep(500)
  const start = await ink()
  check('the figure is drawn', start.figure.n > 50 && start.figure.w > 20, JSON.stringify(start.figure))

  // ---- Lasso it --------------------------------------------------------------------------------------
  await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
  await sleep(300)
  const midX = start.figure.x + start.figure.w / 2
  const midY = start.figure.y + start.figure.h / 2
  const reach = Math.max(start.figure.w, start.figure.h) / 2 + 24
  await drag(Array.from({ length: 25 }, (_, k) => ({ x: midX + Math.cos(k / 24 * Math.PI * 2) * reach, y: midY + Math.sin(k / 24 * Math.PI * 2) * reach })))
  await sleep(300)
  const framed = await selectionBox()
  check('the lasso selects the figure with grips', Boolean(framed) && await page.locator('.lw-selection-rect.is-editable .lw-selection-scale.is-se').count() === 1, JSON.stringify(framed))
  // Regression: the box hugged the figure's one point (about 20 px) instead of its drawing.
  check('the selection box frames the whole figure',
    Boolean(framed) && framed.x <= start.figure.x + 1 && framed.y <= start.figure.y + 1
      && framed.x + framed.w >= start.figure.x + start.figure.w - 1 && framed.y + framed.h >= start.figure.y + start.figure.h - 1
      && framed.w <= start.figure.w + 60 && framed.h <= start.figure.h + 60,
    JSON.stringify({ framed, figure: start.figure }))

  // ---- Drag the corner grip outwards ----------------------------------------------------------------------
  const se = await center('.lw-selection-scale.is-se')
  await drag(steps(se, { x: se.x + framed.w * 0.8, y: se.y + framed.h * 0.8 }, 20))
  await sleep(500)
  const grown = await ink()
  const growth = grown.figure.w / Math.max(1, start.figure.w)
  check('dragging the corner grip makes the drawn figure bigger', growth > 1.4 && grown.figure.h / Math.max(1, start.figure.h) > 1.4, JSON.stringify({ start: start.figure, grown: grown.figure }))
  check('the figure grows away from the fixed top-left corner', Math.abs(grown.figure.x - start.figure.x) < start.figure.w * 0.25 && Math.abs(grown.figure.y - start.figure.y) < start.figure.h * 0.25, JSON.stringify({ start: start.figure, grown: grown.figure }))
  const afterBox = await selectionBox()
  check('the box follows the bigger figure', Boolean(afterBox) && afterBox.w >= grown.figure.w - 1 && afterBox.w <= grown.figure.w + 60, JSON.stringify({ afterBox, figure: grown.figure }))
  // Its edges, not its pixel count: the page can grow with the first change here, and its canvas has a whole number of rows.
  check('other ink stays put', ['x', 'y', 'w', 'h'].every((key) => Math.abs(grown.cyan[key] - start.cyan[key]) < 0.7), JSON.stringify({ start: start.cyan, grown: grown.cyan }))
  strokes = await readStrokes((list) => list.some((stroke) => stroke.figureId && stroke.baseWidth > placed.baseWidth * 1.3))
  const saved = strokes.find((stroke) => typeof stroke.figureId === 'string')
  check('the saved figure is bigger (baseWidth) with a thicker line (figureLineWidth)',
    Boolean(saved) && saved.baseWidth > placed.baseWidth * 1.3 && saved.figureLineWidth > placed.figureLineWidth && saved.points.length === 1 && saved.figureId === placed.figureId,
    JSON.stringify(saved && [saved.baseWidth, saved.figureLineWidth, placed.baseWidth, placed.figureLineWidth]))

  const savedInk = parseFamd(fs.readFileSync(notePath, 'utf8')).payload.ink
  const savedBar = savedInk.strokes.find((stroke) => stroke.color === bar.color)
  const drift = Math.max(...bar.points.map((point, k) => Math.hypot(savedBar.points[k].x * savedInk.sourceWidth - point.x * 900, savedBar.points[k].y * savedInk.sourceHeight - point.y * 1273)))
  check('other ink is saved on its old spot', drift < 0.05, `${drift.toFixed(4)} px, page ${savedInk.sourceWidth} x ${savedInk.sourceHeight}`)

  // ---- Undo -----------------------------------------------------------------------------------------------
  await press('Control+z')
  await sleep(400)
  const undone = await ink()
  check('one undo brings the figure back to its size', Math.abs(undone.figure.w - start.figure.w) <= 2 && Math.abs(undone.figure.x - start.figure.x) <= 2 && Math.abs(undone.figure.y - start.figure.y) <= 2, JSON.stringify({ start: start.figure, undone: undone.figure }))
  console.log(JSON.stringify({ start: start.figure, grown: grown.figure, saved: saved && [saved.baseWidth, saved.figureLineWidth] }))
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`figure resize electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
